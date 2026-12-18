import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import {parseCompact, taxNotes, candidatePayment, closureBlocks,vatAnnex,reviewableDin,reviewForDraft,vatReconciliation,vatAccountProposal} from '../src/lib/monthlyVat.ts';

const db = new PGlite();
const admin = randomUUID(), viewer = randomUUID();
let checks = 0;
const ok = (actual, expected) => { assert.deepEqual(actual, expected); checks++; };
const q = async (sql, args=[]) => (await db.query(sql,args)).rows;
const reject = async (operation, pattern) => { await assert.rejects(operation,pattern); checks++; };
try {
  await db.exec(`
    create role authenticated; create role service_role; create role anon;
    create schema auth; create schema storage;
    create type public.app_role as enum ('administrador','vendedor','visualizador');
    create table auth.users(id uuid primary key);
    insert into auth.users values ('${admin}'),('${viewer}');
    create table public.profiles(id uuid primary key,full_name text default '',role public.app_role,active boolean default true);
    insert into public.profiles(id,role) values ('${admin}','administrador'),('${viewer}','visualizador');
    create function auth.uid() returns uuid language sql stable as $$select '${admin}'::uuid$$;
    create function auth.role() returns text language sql stable as $$select coalesce(nullif(current_setting('test.role',true),''),'service_role')$$;
    create function public.current_role() returns public.app_role language sql stable as $$select coalesce(nullif(current_setting('vat.profile',true),''),'administrador')::public.app_role$$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
    create table public.accounting_snapshots(id uuid default gen_random_uuid());
  `);
  const base=(await readFile(new URL('../supabase/accounting_center.sql',import.meta.url),'utf8')).replace(/create extension if not exists pgcrypto;/i,'');
  await db.exec(base.slice(0,base.indexOf('begin;')));
  await db.exec(base.slice(base.indexOf('begin;')));

  const migration=await readFile(new URL('../supabase/accounting_monthly_vat.sql',import.meta.url),'utf8');
  await db.exec(migration);await db.exec(migration);
  const entity=(await q('select id from accounting_entities limit 1'))[0].id;
  await db.exec("set test.role='authenticated';set role authenticated");
  const sample=['FORMULARIO 29','FOLIO','[07]','1234567','RUT','[03]','77.724.382-9','PERIODO','[15]','202601',
    'Código','Glosa','Valor','538','TOTAL DEBITOS','1.000','537','TOTAL CREDITOS','600','535','IMPORTACIONES','300',
    '089','IMPUESTO IVA','400','062','PPM','80','547','TOTAL DETERMINADO','480','TOTAL A PAGAR DENTRO DEL PLAZO LEGAL','91','480','+',
    'Más IPC','92','10','+','Más Interés','93','20','+','CONDONACIÓN','795','10','-','TOTAL A PAGAR CON RECARGO','94','500','=',
    'Fecha de Presentación','Primitiva','BANCO','PEL','15/02/2026'];
  const parse=(s=sample)=>parseCompact(s,'77724382-9','0'.repeat(64),1);
  const f=parse();
  ok([f.debit,f.credits,f.imports,f.payable,f.total],[1000,600,300,500,480]);
  assert.throws(()=>parse(sample.filter(x=>x!=='537')),/Faltan/);
  assert.throws(()=>parse(sample.map(x=>x==='500'?'480':x)),/cuadran/);
  assert.throws(()=>parse(sample.map(x=>x==='77.724.382-9'?'11.111.111-1':x)),/RUT/);
  const save=async(action,...items)=>(await q("select accounting_vat_update($1,$2,$3) as n",[entity,action,JSON.stringify(items)]))[0].n;
  const review=async()=>(await q("select accounting_vat_review($1,'2026-01-01','2026-02-28') as months",[entity]))[0].months;
  const jan=async()=>(await review())[0];
  await db.exec("set vat.profile='vendedor'");
  await reject(save('import',f),/permiso/);
  await reject(review(),/autorizado/);
  await db.exec("set vat.profile='administrador'");
  await reject(save('import',{...f,rut:'1-9'}),/Identidad/);
  await reject(save('import',{...f,vat:0}),/cuadran/);
  ok(await save('import',f),1);ok(await save('import',f),0);
  await reject(save('import',{...f,folio:'7896781'}),/otro F29/);
  ok((await jan()).priorCredit,0);
  const recon={month:f.month,version:1,bankId:null,proof:null,dins:[]};
  await reject(save('draft',recon),/Revisar|abierto/);
  await reject(save('evidence',{...recon,bankId:randomUUID()}),/Cargo/);
  await db.exec('reset role');
  const accounts=Object.fromEntries((await q('select classification,id from accounting_accounts where entity_id=$1',[entity])).map(r=>[r.classification,r.id]));
  const bank=(await q("insert into accounting_bank_accounts(entity_id,institution,account_name,account_number_masked,ledger_account_id) values($1,'Banco','CLP','test',$2) returning id",[entity,accounts.bank_scotiabank_clp]))[0].id;
  const tx=(await q("insert into accounting_bank_transactions(entity_id,bank_account_id,transaction_date,description,debit,amount,amount_clp,fingerprint) values($1,$2,'2026-02-16','SII',500,-500,-500,$3) returning *",[entity,bank,randomUUID()]))[0];
  tx.transaction_date=tx.transaction_date.toISOString().slice(0,10);
  ok(candidatePayment(f,tx),true);ok(candidatePayment(f,{...tx,amount_clp:-499}),false);
  await db.exec("set role authenticated");
  const evidence={...recon,bankId:tx.id,dins:[{number:'12345678-1',paid:'2026-01-16',amount:300,proof:'TGR de prueba'}]};
  ok(await save('evidence',evidence),1);
  await reject(save('evidence',evidence),/cambió/);
  ok((await jan()).bankValid,true);
  ok((await jan()).proof,null);
  const feb={...f,month:'2026-02',folio:'7654321',filed:'2026-03-01'};
  await save('import',feb);
  await reject(save('evidence',{...evidence,month:feb.month,bankId:null,dins:[{...evidence.dins[0],paid:'2026-02-01'}]}),/DIN ya/);
  const notes=taxNotes(await review(),'2026-01-01','2026-01-31');
  const october={...await jan(),bankValid:false};
  const annex=vatAnnex([october],'2026-01-01','2026-02-28',[tx,tx]);
  ok(annex.rows[0].at(-1),'Revisar varios');
  ok(annex.rows[0][10],null);
  ok(annex.rows[0][6],300);
  ok(vatAnnex([october],'2026-01-02','2026-02-28',[tx]),null);
  ok(vatAnnex([october],'2026-01-01','2026-01-31',[tx]).rows[0].at(-1),'Sin vínculo');
  ok(notes[1].body.startsWith('0 pagos'),true);
  ok(taxNotes(await review(),'2026-01-11','2026-01-31').length,0);
  const fixture={entity_id:entity,entry_date:'2026-01-10',description:'Movimientos prueba',lines:[
    {account_id:accounts.vat_debit,credit_clp:1000},{account_id:accounts.vat_credit,debit_clp:600},
    {account_id:accounts.receivables,debit_clp:400}]};
  const entry=(await q('select accounting_create_journal_entry($1) as id',[fixture]))[0].id;
  await q('select accounting_post_journal_entry($1)',[entry]);
  ok(closureBlocks(await jan()),[]);
  ok(closureBlocks({...await jan(),priorCredit:10,bookCredit:590}).length,2);
  await db.exec("reset role; update accounting_periods set status='review' where '2026-01-31' between starts_on and ends_on; set role authenticated");
  await reject(save('draft',{...recon,version:2}),/no abierto/);
  await db.exec("reset role; update accounting_periods set status='open' where '2026-01-31' between starts_on and ends_on; set role authenticated");
  ok(await save('draft',{...recon,version:2}),1);
  const result=await jan();
  ok(result.status,'draft');ok(result.bookDebit,1000);
  await reject(save('draft',{...recon,version:3}),/existe/);
  await q('select accounting_post_journal_entry($1)',[result.entry]);
  ok((await jan()).status,'posted');ok((await jan()).bookDebit,1000);
  ok((await review())[1].priorDebit,0);ok((await review())[1].priorCredit,0);
  const february=async()=>(await review())[1];
  const din={number:'12345679-1',paid:'2026-02-07',amount:312.63,proof:'Comprobante sintético'};
  const docs={month:feb.month,version:1,dins:[din],bankId:null,proof:null};
  const identity={month:feb.month,version:2};
  const reason='Verificado pago por DIN. Solo se utiliza el crédito declarado.';
  const override={number:din.number,paidVat:din.amount,appliedVat:300,reason};
  await reject(save('draft',{...identity,version:1,dinReview:override}),/Verifica la DIN/);
  await reject(save('evidence',{...docs,dinReview:override}),/solo corresponde/);
  await save('evidence',docs);
  const before=await february();
  ok(reviewForDraft(before,reason),override);
  ok(reviewForDraft(before,'   '),null);
  ok(reviewableDin({...before,dins:[din,din]}),null);
  ok(reviewableDin({...before,dins:[{...din,amount:299}]}),null);
  ok(reviewableDin({...before,form:{...feb,imports:0}}),null);
  ok(closureBlocks(before,reason).length,2);
  await reject(save('draft',{...identity,dinReview:override}),/Revisar/);
  const febEntry=(await q('select accounting_create_journal_entry($1) as id',[{...fixture,entry_date:'2026-02-10'}]))[0].id;
  await q('select accounting_post_journal_entry($1)',[febEntry]);
  ok(closureBlocks(await february()).length,1);
  ok(closureBlocks(await february(),reason),[]);
  ok(closureBlocks({...await february(),priorCredit:1},reason).length,1);
  await reject(save('draft',identity),/Revisar/);
  for (const bad of [{number:'12345678-1'},{appliedVat:301},{paidVat:313},{reason:'breve'},{pending:0}]) {
    await reject(save('draft',{...identity,dinReview:{...override,...bad}}),/Verifica la DIN/);
  }
  await db.exec("set vat.profile='vendedor'");
  await reject(save('draft',{...identity,dinReview:override}),/permiso/);
  await db.exec("set vat.profile='finanzas'");
  await reject(save('draft',{...identity,dinReview:override}),/Administración/);
  await db.exec("set vat.profile='administrador'");
  await reject(save('draft',{...identity,version:1,dinReview:override}),/cambió/);
  ok(await save('draft',{...identity,dinReview:override}),1);
  const draft=await february();
  ok(draft.status,'draft');
  ok(draft.dins,[din]);
  ok(draft.dinReview,{...override,pending:12.63});
  ok(draft.form.imports,300);
  ok(taxNotes([draft],'2026-02-01','2026-02-28').some(x=>x.body.includes('12,63')),true);
  await reject(save('draft',{...identity,version:draft.version,dinReview:override}),/existe/);
  await reject(save('evidence',{...docs,version:draft.version,dins:[]}),/vinculado/);
  await q('select accounting_post_journal_entry($1)',[draft.entry]);
  ok((await february()).dinReview,draft.dinReview);
  ok((await february()).bookCredit,600);
  ok((await february()).bookDebit,1000);
  await db.exec('reset role');
  const lines=await q('select a.classification,l.debit_clp::int dr,l.credit_clp::int cr from accounting_journal_lines l join accounting_accounts a on l.account_id=a.id where l.entry_id=$1',[draft.entry]);
  ok(Object.fromEntries(lines.map(l=>[l.classification,l.dr-l.cr])),{vat_debit:1000,vat_credit:-600,taxes_payable:-400});
  ok((await q("select count(*)::int n from accounting_audit_events where action='vat.draft' and reason=$1 and actor_id=$2",[reason,admin]))[0].n,1);
  // The confirmed credit exceeds sales VAT. Only the sales VAT is cleared.
  await db.exec('set role authenticated');
  const third={...f,month:'2026-03',filed:'2026-04-10',folio:'7654322',credits:1250,remaining:250,vat:0,total:80,payable:80};
  await save('import',third);
  const thirdId={month:third.month,version:2};
  const thirdDin={...din,number:'12345680-1',paid:'2026-03-07'};
  await save('evidence',{...recon,month:third.month,dins:[thirdDin]});
  const tEntry=(await q('select accounting_create_journal_entry($1) as id',[{...fixture,entry_date:'2026-03-08',lines:[
    {account_id:accounts.vat_debit,credit_clp:1000},{account_id:accounts.vat_credit,debit_clp:1250},
    {account_id:accounts.payables,credit_clp:250}]}]))[0].id;
  await q('select accounting_post_journal_entry($1)',[tEntry]);
  const next=async()=>(await q("select accounting_vat_review($1,'2026-03-01','2026-04-30') as months",[entity]))[0].months;
  const thirdReview=reviewForDraft((await next())[0],reason);
  ok(await save('draft',{...thirdId,dinReview:thirdReview}),1);
  const thirdDraft=(await next())[0];
  ok(thirdDraft.status,'draft');
  await q('select accounting_post_journal_entry($1)',[thirdDraft.entry]);
  const [march,april]=await next();
  ok([march.status,march.dinReview.pending,april.priorCredit,april.priorDebit],['posted',12.63,250,0]);
  await db.exec('reset role');
  ok((await q('select count(*)::int n from accounting_journal_lines where entry_id=$1',[march.entry]))[0].n,2);
  ok((await q('select reconciliation_status from accounting_bank_transactions where id=$1',[tx.id]))[0].reconciliation_status,'unmatched');
  // Dos arrastres sintéticos: baja por redondeo y alza al cambiar la UTM.
  await db.exec('set role authenticated');
  const readMonth=async month=>(await q("select accounting_vat_review($1,$2,($2::date+interval '1 month - 1 day')::date) as months",[entity,month+'-01']))[0].months[0];
  async function simulate(n,carry,generated) {
    const month='2026-0'+n, credits=carry+generated;
    await save('import',{...third,month,folio:'765433'+n,filed:'2026-'+String(n+1).padStart(2,'0')+'-10',imports:0,carry,credits,remaining:credits-1000});
    const lines=[{account_id:accounts.vat_debit,credit_clp:1000}];
    if(generated) lines.push({account_id:accounts.vat_credit,debit_clp:generated});
    if(generated<1000) lines.push({account_id:accounts.receivables,debit_clp:1000-generated});
    if(generated>1000) lines.push({account_id:accounts.payables,credit_clp:generated-1000});
    const id=(await q('select accounting_create_journal_entry($1) as id',[{...fixture,entry_date:month+'-08',lines}]))[0].id;
    await q('select accounting_post_journal_entry($1)',[id]);
    return {month,version:1};
  }
  const postMonth=async item=>{
    ok(await save('draft',item),1);
    const d=await readMonth(item.month);
    ok(d.status,'draft');
    await q('select accounting_post_journal_entry($1)',[d.entry]);
    return readMonth(item.month);
  };
  await postMonth(await simulate(4,250,750));
  await postMonth(await simulate(5,0,1000));
  const june=await simulate(6,0,221000);
  const july=await simulate(7,219962,0);
  const august=await simulate(8,219466,0);
  ok((await readMonth(july.month)).carryReview.posted,false);
  await postMonth(june);
  const noAccount=(await readMonth(july.month)).carryReview;
  const j=await readMonth(july.month), a=await readMonth(august.month);
  ok(vatReconciliation([a,j]),{month:'2026-08',count:2,net:218000,difference:466,credit:0,debit:0,vat:0,indexation:466,unverified:0,remaining:218466});
  ok(vatReconciliation([{...j,carryReview:null},a]).unverified,-38);
  ok(vatReconciliation([j,{...a,month:'2026-09'}]),null);
  ok(vatReconciliation([j,{...a,status:'posted'}]),null);
  ok(vatReconciliation([j,{...a,priorCredit:900}]),null);
  ok(vatReconciliation([{...j,bookCredit:5},{...a,priorCredit:a.priorCredit+5}]).credit,-5);
  ok(vatReconciliation([j,{...a,bookDebit:1050}]).debit,50);
  ok([noAccount.accountCode,noAccount.amount],[null,-38]);
  await reject(save('draft',{...july,carryReview:noAccount}),/Verifica el cierre/);
  await db.exec("reset role");
  ok(vatAccountProposal('other',[]),null);
  for(const kind of ['loss','gain']) {
    const {code,name,accountType,classification,currency,allowsPosting}=vatAccountProposal(kind,[]);
    ok(vatAccountProposal(kind,[{code,classification:'other'}]),null);
    ok(vatAccountProposal(kind,[{code:'other',classification}]),null);
    await q(`insert into accounting_accounts(entity_id,code,name,account_type,normal_balance,classification,currency,allows_posting)
      values ($1,$2,$3,$4,$5,$6,$7,$8)`,[entity,code,name,accountType,accountType==='expense'?'debit':'credit',classification,currency,allowsPosting]);
  }
  await db.exec("set role authenticated");
  for(const [item,delta,code] of [[july,-38,'6.1.04'],[august,504,'4.1.04']]) {
    const current=await readMonth(item.month);
    const {carryReview}=current;
    ok([carryReview.amount,carryReview.accountCode,carryReview.posted],[delta,code,true]);
    ok(closureBlocks(current).length,1);
    ok(closureBlocks(current,'',true),[]);
    ok(closureBlocks({...current,bookCredit:1},'',true).length,1);
    ok(closureBlocks({...current,priorCredit:1},'',true).length,1);
    await reject(save('draft',item),/Revisar/);
    await reject(save('draft',{...item,carryReview:{...carryReview,amount:delta+1}}),/Verifica el cierre/);
    await reject(save('draft',{...item,carryReview:null}),/Verifica el cierre/);
    await db.exec("set vat.profile='finanzas'");
    await reject(save('draft',{...item,carryReview}),/Administración/);
    await db.exec("set vat.profile='administrador'");
    const closed=await postMonth({...item,carryReview});
    ok(closed.carryReview,carryReview);
    ok(closed.bookCredit,0);
    await reject(save('draft',{...item,version:closed.version,carryReview}),/existe/);
    await db.exec("reset role");
    ok((await q('select (l.credit_clp-l.debit_clp)::int net from accounting_journal_lines l join accounting_accounts a on a.id=l.account_id where l.entry_id=$1 and a.code=$2',[closed.entry,code]))[0].net,delta);
    await db.exec("set role authenticated");
  }
  ok((await readMonth('2026-09')).priorCredit,218466);
  await simulate(9,218467,0);
  ok((await readMonth('2026-09')).carryReview,null);
  console.log('IVA mensual: '+checks+' controles correctos.');
} finally {await db.close();}
