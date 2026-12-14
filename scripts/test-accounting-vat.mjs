import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import {parseCompact, taxNotes, candidatePayment, closureBlocks,vatAnnex} from '../src/lib/monthlyVat.ts';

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
  ok(closureBlocks({...await jan(),priorCredit:10,bookCredit:590}).length,1);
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
  ok((await q('select reconciliation_status from accounting_bank_transactions where id=$1',[tx.id]))[0].reconciliation_status,'unmatched');
  console.log('IVA mensual: '+checks+' controles correctos.');
} finally {await db.close();}
