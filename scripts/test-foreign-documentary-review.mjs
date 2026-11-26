import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { foreignDocumentaryReviewPreview, foreignDocumentaryReviewKey } from '../supabase/functions/accounting-center/foreign-documentary-review.ts';
import { dashboardPurchaseEvidence, dashboardPendingInternationalEvidence } from '../supabase/functions/accounting-center/dashboard-purchases.ts';

const entity='11111111-1111-4111-8111-111111111111', actor='22222222-2222-4222-8222-222222222222';
const op='33333333-3333-4333-8333-333333333333', correlation='44444444-4444-4444-8444-444444444444';
const date='2026-11-25T12:00:00.000Z', reason='El usuario confirma la importacion y contabilizacion en Facto.';
const operation={id:op,reference:'TEST-IMPORT',title:'Importacion de prueba',status:'production',updated_at:date};
function source(i=1) {
  return {id:`55555555-5555-4555-8555-${String(i).padStart(12,'0')}`, entity_id:entity, source_type:'FACTO',
    document_type:'purchase_document', external_id:`native-${i}`,folio:String(i),issued_on:'2026-11-22',
    counterpart_tax_id:'TEST-SUPPLIER',counterpart_name:'Proveedor de prueba',currency:'CLP',exchange_rate:1,
    net_amount:100,tax_amount:19,exempt_amount:0,total_amount:119,total_clp:119,status:'pending',data_quality:'pending',updated_at:date,
    raw_payload:{document_id:`native-${i}`,document_type_id:57,received_issued_flag:0,document_status:1,
      document_number:String(i),issue_date:'2026-11-22',issuer_name:'Proveedor de prueba',issuer_tax_id_code:'TEST-SUPPLIER',
      currency_id:39,net_amount:100,taxes_amount:19,total_amount:119}};
}
test('Preview validates exact source and does not create accounting evidence', async()=>{
  const docs=[source(1),source(2),source(3)], original=structuredClone(docs);
  const p=foreignDocumentaryReviewPreview(docs,operation,entity,'2026-11-25');
  assert.equal(p.netClp,300); assert.equal(p.documents.length,3); assert.deepEqual(docs,original);
  const key=await foreignDocumentaryReviewKey(p,reason);
  assert.equal(key.length,64);
  assert.notEqual(key,await foreignDocumentaryReviewKey(p,reason+' distinto'));
  assert.notEqual(key,await foreignDocumentaryReviewKey({...p,operation:{...p.operation,updatedAt:'changed'}},reason));
  assert.equal(dashboardPurchaseEvidence(docs,'2026-11-25').length,0);
});
test('Preview rejects invalid, duplicate, cross-entity, stale and conflicting sources',()=>{
  for(const change of [{entity_id:'other'},{status:'posted'},{data_quality:'inconsistent'},{total_amount:120},
    {foreign_trade_operation_id:'other'},{updated_at:null},{currency:'USD'},{issued_on:'2027-01-01'}])
    assert.throws(()=>foreignDocumentaryReviewPreview([{...source(),...change}],operation,entity,'2026-11-25'));
  assert.throws(()=>foreignDocumentaryReviewPreview([source(),source()],operation,entity,'2026-11-25'));
  assert.throws(()=>foreignDocumentaryReviewPreview([source()],{...operation,status:'cancelled'},entity,'2026-11-25'));
});
test('Validated purchase enters purchases once, not pending evidence',()=>{
  const doc={...source(),status:'validated',data_quality:'validated'};
  assert.equal(dashboardPendingInternationalEvidence([doc],'2026-11-25').length,0);
  assert.equal(dashboardPurchaseEvidence([doc,doc],'2026-11-25').reduce((s,d)=>s+d.netClp,0),100);
});

test('Atomic database review, permissions, concurrency, no posting and invalidation',async()=>{
  const db=new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create table profiles(id uuid primary key,role text,active boolean);
      create table import_shipments(id uuid primary key,status text,reference text,supplier_proforma_number text,updated_at timestamptz);
      create table accounting_source_documents(id uuid primary key,entity_id uuid,source_type text,document_type text,
        external_id text,folio text,issued_on date,counterpart_tax_id text,counterpart_name text,currency text,
        exchange_rate numeric,net_amount numeric,exempt_amount numeric,tax_amount numeric,total_amount numeric,total_clp numeric,
        status text,data_quality text,raw_payload jsonb,updated_at timestamptz);
      create table accounting_audit_events(entity_id uuid,actor_id uuid,action text,entity_type text,entity_id_text text,
        reason text,previous_value jsonb,new_value jsonb,correlation_id uuid);
      create table accounting_journal_entries(id uuid,source_document_id uuid,status text);
      create table accounting_payables(id uuid);
      create table inventory_movements(id uuid);`);
    const migration=await readFile(new URL('../supabase/migrations/20261125223044_facto_foreign_documentary_review.sql',import.meta.url),'utf8');
    await db.exec(migration); await db.exec(migration);
    await db.query('insert into profiles values($1,$2,true)',[actor,'administrador']);
    await db.query('insert into import_shipments values($1,$2,$3,$4,$5)',[op,'production','TEST-IMPORT','TEST-PI',date]);
    for(const doc of [source(1),source(2),source(3)]) {
      const fields=Object.keys(doc);
      await db.query(`insert into accounting_source_documents(${fields.join(',')}) values(${fields.map((_,i)=>'$'+(i+1)).join(',')})`,Object.values(doc));
    }
    const expected=[source(1),source(2),source(3)].map(d=>({id:d.id,updatedAt:d.updated_at}));
    const apply=(selection=expected)=>db.query('select accounting_confirm_foreign_documentary_review($1,$2,$3,$4,$5,$6,$7) as result',
      [entity,op,date,JSON.stringify(selection),reason,actor,correlation]);
    async function fails(setup,pattern,selection=expected) {
      await db.exec('begin');
      try { if(setup)await db.exec(setup); await assert.rejects(()=>apply(selection),pattern); }
      finally { await db.exec('rollback'); }
      assert.equal((await db.query('select count(*)::int as n from accounting_audit_events')).rows[0].n,0);
    }
    await fails("set local role authenticated",/permission denied/);
    await db.exec('grant select,update on accounting_source_documents to authenticated');
    await db.exec('begin; set local role authenticated');
    await assert.rejects(()=>db.query('update accounting_source_documents set foreign_trade_operation_id=$1 where id=$2',[op,source(1).id]),/backend_required/);
    await db.exec('rollback');
    await fails("update profiles set role='vendedor'",/admin_required/);
    await fails("update profiles set active=false",/admin_required/);
    await fails("update import_shipments set status='cancelled'",/operation_changed/);
    await fails("update import_shipments set updated_at=now()",/operation_changed/);
    await fails(`update accounting_source_documents set updated_at=now() where id='${source(3).id}'`,/source_changed/);
    await fails(`update accounting_source_documents set status='posted' where id='${source(3).id}'`,/not_eligible/);
    await fails(`delete from accounting_source_documents where id='${source(3).id}'`,/source_changed/);
    await fails('',/duplicate_selection/,[expected[0],expected[0]]);
    await fails(`insert into accounting_journal_entries values('${correlation}','${source(3).id}','posted')`,/existing_crm_posting/);
    await fails(`insert into accounting_source_documents select '66666666-6666-4666-8666-666666666666'::uuid,
      entity_id,source_type,document_type,external_id,folio,issued_on,counterpart_tax_id,counterpart_name,currency,
      exchange_rate,net_amount,exempt_amount,tax_amount,total_amount,total_clp,status,data_quality,raw_payload,updated_at,
      foreign_trade_operation_id,documentary_review from accounting_source_documents where id='${source(1).id}'`,/duplicate_source/);
    const result=(await apply()).rows[0].result;
    assert.equal(result.reviewed,3); assert.equal(result.netClp,300); assert.equal(result.journalEntriesCreated,0);
    const docs=(await db.query('select * from accounting_source_documents')).rows;
    assert.ok(docs.every(d=>d.status==='validated' && d.data_quality==='validated' && d.foreign_trade_operation_id===op
      && d.documentary_review.facto_accounting==='confirmed_by_user' && !d.documentary_review.crm_posting_created));
    assert.equal((await db.query('select count(*)::int as n from accounting_audit_events')).rows[0].n,3);
    await assert.rejects(()=>apply(),/source_changed|not_eligible/);
    for(const table of ['accounting_journal_entries','accounting_payables','inventory_movements'])
      assert.equal((await db.query(`select count(*)::int as n from ${table}`)).rows[0].n,0);
    assert.equal((await db.query('select status from import_shipments')).rows[0].status,'production');
    await db.query("update accounting_source_documents set raw_payload=raw_payload || '{\"changed\":true}'::jsonb where id=$1",[source(1).id]);
    const changed=(await db.query('select status,data_quality,documentary_review from accounting_source_documents where id=$1',[source(1).id])).rows[0];
    assert.equal(changed.status,'pending'); assert.equal(changed.data_quality,'pending'); assert.equal(changed.documentary_review.status,'stale');
    await db.query("update accounting_source_documents set status='posted' where id=$1",[source(2).id]);
    await assert.rejects(()=>db.query('update accounting_source_documents set net_amount=200 where id=$1',[source(2).id]),/posted_source_changed/);
  } finally { await db.close(); }
});
