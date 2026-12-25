import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function testInvoiceOffset(db, entity, admin) {
  const one = async (sql, params=[]) => (await db.query(sql,params)).rows[0];
  await db.exec(await readFile(new URL("../supabase/migrations/20261225183038_accounting_invoice_offsets.sql", import.meta.url),"utf8"));
  await db.exec("create or replace function auth.role() returns text language sql stable as $$ select 'authenticated'::text $$");
  const {id: batch} = await one(`insert into accounting_import_batches
    (entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,imported_by,summary,created_at)
    values($1,'COLLECTIONS','facto_unpaid_documents','imported','test.xlsx','test-offset',2,2,$2,
    '{"receivables_complete":true,"payables_complete":true}',now()+interval '1 hour') returning id`,[entity,admin]);
  await one(`insert into accounting_accounts(entity_id,code,name,account_type,normal_balance,classification)
    values($1,'1.2.01','Equipos','asset','debit','fixed_assets_hvac')`,[entity]);
  const make = async sale => {
    const folio = sale ? "99011" : "99012";
    const {id} = await one(`insert into accounting_source_documents(entity_id,source_type,source_key,document_type,folio,
      counterpart_tax_id,issued_on,total_amount,total_clp,net_amount,tax_amount,status,data_quality,raw_payload)
      values($1,'FACTO',$2,$3,$4,'11111111-1','2026-02-12',11900,11900,10000,1900,$5,'validated',$6)
      returning id`,[entity,"offset:"+folio,sale?"sales_invoice":"purchase_invoice",folio,sale?"posted":"validated",
      {received_issued_flag:sale?1:0,document_type_taxbureau:33,document_status:1}]);
    const party=sale?"customer":"supplier";
    const aux=await one(`insert into accounting_${sale?"receivables":"payables"}(entity_id,source_document_id,
      ${party}_name,${party}_tax_id,document_number,issued_on,original_amount,original_amount_clp,reported_source_batch_id,reported_balance_clp)
      values($1,$2,'Prueba','11.111.111-1',$3,'2026-02-12',11900,11900,$4,11900) returning id`,[entity,id,folio,batch]);
    if (sale) {
      const account=async code=>(await one("select id from accounting_accounts where entity_id=$1 and code=$2",[entity,code])).id;
      const payload={entity_id:entity,entry_date:"2026-02-12",description:"Venta de prueba",status:"validated",
        lines:[{account_id:await account("1.1.10"),debit_clp:11900},{account_id:await account("4.1.01"),credit_clp:11900}]};
      const {j}=await one("select accounting_create_journal_entry($1,$2) j",[payload,admin]);
      await one("update accounting_journal_entries set source_document_id=$1 where id=$2",[id,j]);
      await one("select accounting_post_journal_entry($1)",[j]);
    }
    return aux.id;
  };
  const r=await make(true),p=await make(false);
  const call=async(key=null, vat="Respaldo RCV de prueba")=>(await one(
    "select accounting_invoice_offset($1,$2,$3,'2026-02-15','Acuerdo de prueba',$4,$5,$6) result",
    [entity,r,p,vat,key!==null,key])).result;
  const balances=()=>one(`select r.balance_clp::int ar,p.balance_clp::int ap,p.reported_balance_clp::int reported,
    (select count(*)::int from accounting_bank_transactions) banks from accounting_receivables r,accounting_payables p
    where r.id=$1 and p.id=$2`,[r,p]);
  const before=await balances();
  await assert.rejects(call(null,""),/respaldo del IVA/);
  await one("update profiles set active=false where id=$1",[admin]);
  await assert.rejects(call(),/administración/);
  await one("update profiles set active=true where id=$1",[admin]);
  const {key,assetPurchase}=await call();
  assert.equal(assetPurchase,true);
  await one("update accounting_payables set supplier_tax_id='22222222-2' where id=$1",[p]);
  await assert.rejects(call(key),/RUT/);
  await one("update accounting_payables set supplier_tax_id='11.111.111-1' where id=$1",[p]);
  await assert.rejects(call(key,"Respaldo modificado"),/Cambió/);
  await db.exec("alter table accounting_audit_events add constraint test_offset_abort check (action<>'invoice.offset')");
  await assert.rejects(call(key),/test_offset_abort/);
  await db.exec("alter table accounting_audit_events drop constraint test_offset_abort");
  assert.deepEqual(await balances(),before);
  const result=await call(key);
  assert.ok(result.entry && result.purchaseEntry);
  assert.deepEqual(await balances(),{...before,ar:0,ap:0});
  await assert.rejects(call(key),/saldos/);
  const reverse=async num=>one(`select accounting_reverse_journal_entry(id,'2026-02-16','Reversa de prueba')
    from accounting_journal_entries where entity_id=$1 and entry_number=$2`,[entity,num]);
  await assert.rejects(reverse(result.purchaseEntry),/Revierte primero/);
  await reverse(result.entry);
  assert.deepEqual(await balances(),before);
  const repeat=await call();
  assert.equal(repeat.assetPurchase,false);
  assert.equal((await call(repeat.key)).purchaseEntry,null);
  assert.deepEqual(await balances(),{...before,ar:0,ap:0});
  console.log("Compensación: permisos, RUT, IVA, cambio concurrente, atomicidad, duplicado, reversa y reutilización verificados.");
}
