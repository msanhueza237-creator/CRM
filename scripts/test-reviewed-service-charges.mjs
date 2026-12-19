import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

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
  await db.exec("set timezone='UTC'");


  const read = file => readFile(new URL('../supabase/'+file,import.meta.url),'utf8');
  await db.exec((await read('accounting_facto_excel_imports.sql')).split('alter table public.accounting_checks')[0]);
  await db.exec(await read('accounting_monthly_vat.sql'));
  await db.exec('create table accounting_facto_sync_leases(entity_id uuid,expires_at timestamptz)');
  const sql=await read('repairs/settle_reviewed_service_charges.sql');
  const id=async(s,a=[]) => (await q(s+' returning id',a))[0].id;
  const [{entity,buyer}]=await q("select id entity,replace(tax_id,'.','') buyer from accounting_entities limit 1");
  const accounts=Object.fromEntries((await q('select id,code from accounting_accounts where entity_id=$1',[entity])).map(a=>[a.code,a.id]));
  const bank=await id(`insert into accounting_bank_accounts(entity_id,institution,account_name,account_number_masked,ledger_account_id)
    values($1,'Mercado Pago','Test','Test',$2)`,[entity,accounts['1.1.04']]);
  const batch=await id(`insert into accounting_import_batches(entity_id,source_type,import_profile,status,file_name,file_hash,summary)
    values($1,'MERCADO_PAGO','MERCADO_PAGO_RELEASE_V1','partial','Test','hash','{"confirmed_at":"ok"}')`,[entity]);
  const plan={entity,buyer,supplier:'test',concept:'test services',items:[],tax:57,total:357};
  let row=0;
  for(const month of [1,2,3]){
    const start='2025-0'+month+'-01',date='2025-0'+month+'-05',folio='test'+month,form='form'+month;
    await q('insert into accounting_vat_months(entity_id,period,form,updated_by) values($1,$2,$3,$4)',[entity,start,{folio:form},admin]);
    const raw={issuer_tax_id_code:plan.supplier,receiver_tax_id_code:buyer,document_number:folio,
      received_issued_flag:0,document_status:1,details:[{line_description:plan.concept}]};
    const doc=await id(`insert into accounting_source_documents(entity_id,source_type,source_key,document_type,
      folio,counterpart_tax_id,counterpart_name,issued_on,net_amount,tax_amount,total_amount,total_clp,status,data_quality,raw_payload)
      values($1,'FACTO',$2,'purchase_invoice',$2,'test','Test',$3,100,19,119,119,'validated','validated',$4)`,[entity,folio,start,raw]);
    const item={id:doc,folio,date:start,form,version:1,net:100,vat:19,gross:119,charges:[]};
    if(month===1){
      item.payable=await id(`insert into accounting_payables(entity_id,source_document_id,supplier_tax_id,supplier_name,
        document_number,issued_on,original_amount,original_amount_clp,status,reported_paid_amount_clp,reported_balance_clp,reported_source_batch_id)
        values($1,$2,'test','Test',$3,$4,119,119,'paid',119,0,$5)`,[entity,doc,folio,start,batch]);
      item.draftRef='review-'+folio;
      const lines=[['6.1.01',100],['1.1.30',19],['2.1.01',-119]].map(([k,v])=>
        ({account_id:accounts[k],debit_clp:Math.max(0,v),credit_clp:Math.max(0,-v)}));
      const payload={entity_id:entity,entry_date:start,description:'Revisar los cargos charge1 y charge2',reference:item.draftRef,status:'pending_review',lines};
      const [{draft}]=await q('select accounting_create_journal_entry($1) draft',[payload]);
      item.draft=(await q('select entry_number::int as n from accounting_journal_entries where id=$1',[draft]))[0].n;
    }
    for(const amount of month===1?[30,89]:[119]){
      const operation='charge'+(++row);
      await q(`insert into accounting_import_rows(batch_id,row_number,fingerprint,status,normalized_data)
        values($1,$2,$3,'imported',$4)`,[batch,row,operation,{sourceId:operation,date,amount:-amount,eventKey:operation,decision:'new'}]);
      const tid=await id(`insert into accounting_bank_transactions(entity_id,bank_account_id,import_batch_id,transaction_date,
        description,operation_number,debit,amount,amount_clp,fingerprint,metadata)
        values($1,$2,$3,$4,'Test',$5,$6,-($6::numeric),-($6::numeric),$5,$7)`,
        [entity,bank,batch,date,operation,amount,{mercado_pago_event_key:operation,mercado_pago_description:'payment',evidence_sha256:'hash',source_row:row}]);
      item.charges.push({id:tid,date,amount,operation});
    }
    plan.items.push(item);
  }
  const snapshot=sql.slice(sql.indexOf('with request as'),sql.indexOf('into snapshot;')).replace('select p_plan plan','select $1::jsonb plan');
  const [{hash}]=await q("select encode(sha256(convert_to(("+snapshot+")::text||chr(10)||$1::jsonb::text,'UTF8')),'hex') hash",[plan]);
  await db.exec(sql.replace('__REVIEW_SHA256__',hash));
  const run=async(apply,p=plan)=>(await q('select accounting_settle_reviewed_service_charges($1,$2) result',[p,apply]))[0].result;
  const state=async()=>Object.values((await q(`select (select count(*)::int from accounting_journal_entries) entries,
    (select count(*)::int from accounting_journal_entries where status='posted') posted,
    (select count(*)::int from accounting_reconciliations) matches,
    (select count(*)::int from accounting_bank_transactions where reconciliation_status='matched') movements,
    (select balance_clp::int from accounting_payables where source_document_id=$1) balance`,[plan.items[0].id]))[0]);
  await db.exec("set test.role='authenticated'");
  await reject(()=>run(true),/Servicio contable/);
  await db.exec("set test.role='service_role'");
  ok(await run(false),{applied:false,review:hash,gross:357,vat:57,expense:300});
  ok(await state(),[1,0,0,0,119]);
  await reject(()=>run(true,{...plan,total:358}),/Respaldo/);
  const stopped=async(change,pattern)=>{
    await db.exec('begin');
    try{await db.exec(change);await reject(()=>run(true),pattern)}finally{await db.exec('rollback')}
    ok(await state(),[1,0,0,0,119]);
  };
  await stopped(`insert into accounting_journal_entries(entity_id,period_id,entry_date,description,idempotency_key)
    select entity_id,period_id,entry_date,'Otro asiento para charge1','other' from accounting_journal_entries`,
    /Cargo duplicado/);
  await stopped("update accounting_journal_lines set debit_clp=101 where debit_clp=100",/Respaldo/);
  await stopped("update accounting_bank_transactions set reconciliation_status='matched' where operation_number='charge4'",/Respaldo/);
  await stopped("update accounting_periods set status='closed' where starts_on='2025-03-01'",/no rows/);
  await stopped("update accounting_import_rows set normalized_data=normalized_data||'{\"amount\":-118}'::jsonb where row_number=4",/no rows/);
  await stopped("insert into accounting_facto_sync_leases select id,now()+interval '1 minute' from accounting_entities",/Sincronizacion/);
  const final=await run(true);
  ok(final.applied,true);ok(final.entries.includes(plan.items[0].draft),true);
  ok(await state(),[7,7,4,4,0]);
  ok((await q('select count(*)::int n from accounting_payable_allocations'))[0].n,2);
  ok((await q("select count(*)::int n from accounting_source_documents where status='posted'"))[0].n,3);
  ok((await q("select count(*)::int n from accounting_journal_entries where idempotency_key like 'facto-document:%'"))[0].n,3);
  await reject(()=>run(true),/Respaldo/);
  ok(await state(),[7,7,4,4,0]);
  console.log(checks+' controles de conciliacion verificados');
}finally{await db.close()}
