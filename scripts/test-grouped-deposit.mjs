import assert from "node:assert/strict";

export async function testGroupedDeposit({db,entity,actor,bank,single,count,entry,read}) {
  await db.exec(await read("migrations/20261217180000_accounting_grouped_check_deposit.sql"));
  const batch = async (type,name,n,summary={}) => (await single(`
    insert into accounting_import_batches(entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,imported_by,created_at,summary)
    values($1,$2,$3,'imported',$4,$4,$5,$5,$6,clock_timestamp()+interval '10 seconds',$7) returning id`,
    [entity,type,type==="CHECKS"?"facto_checks_banco_estado":"facto_unpaid_documents",name,n,actor,summary])).id;
  const row = async (id,n,value) => (await single(`
    insert into accounting_import_rows(batch_id,row_number,fingerprint,status,normalized_data)
    values($1,$2,$3,'imported',$4) returning id`,[id,n,id+":"+n,value])).id;
  const bankMove = async (label,desc,amount) => {
    const {id}=await single(`insert into accounting_bank_transactions(entity_id,bank_account_id,transaction_date,description,
      credit,amount,amount_clp,fingerprint) values($1,$2,'2026-02-10',$3,$4,$4,$4,$5) returning id`,[entity,bank,desc,amount,label]);
    await entry("bank-transaction:"+id,amount,"1.1.02","2.1.99");
    return id;
  };
  const saldo=async code=>Number((await single(`select sum(l.debit_clp-l.credit_clp) v from accounting_journal_entries j
    join accounting_journal_lines l on j.id=l.entry_id join accounting_accounts a on l.account_id=a.id
    where j.entity_id=$1 and a.code=$2 and j.entry_date<='2026-02-10' and j.status in ('posted','reversed')`,[entity,code])).v);
  const lot=await batch("CHECKS","multi",3);
  const priorDoc={document_type:"sales_invoice",direction:"sale",document_number:"99003",issued_on:"2026-02-10",
    counterpart_tax_id:"11111111-1",total_clp:2001,reported_paid_clp:2000,reported_balance_clp:1};
  const ids=[];
  for (const i of [1,2,3]) {
    const folio="9900"+i, total=i===3?2001:1000;
    const {id:source}=await single(`insert into accounting_source_documents(entity_id,source_type,source_key,document_type,folio,
      counterpart_name,counterpart_tax_id,issued_on,total_amount,total_clp,status,data_quality)
      values($1,'FACTO',$2,'sales_invoice',$2,'Ejemplo','11111111-1','2026-02-10',$3,$3,$4,'validated') returning id`,
      [entity,folio,total,i===3?"validated":"posted"]);
    await entry("test:invoice:"+folio,total,"1.1.10","4.1.01",source);
    const {id:ar}=await single(`insert into accounting_receivables(entity_id,source_document_id,customer_name,customer_tax_id,
      document_number,issued_on,original_amount,original_amount_clp) values($1,$2,'Ejemplo','11111111-1',$3,'2026-02-10',$4,$4) returning id`,[entity,source,folio,total]);
    const original={kind:"check",check_number:"777"+i,issuer_bank:"Emisor",source_status:"Inactivo",received_on:"2026-02-10",
      source_document_number:folio,customer_tax_id:"11111111-1",amount_clp:1000};
    const sourceRow=await row(lot,i,original);
    const {id}=await single(`insert into accounting_checks(entity_id,receivable_id,customer_name,bank_name,check_number,amount_clp,received_on,status,
      import_batch_id,source_row_id,settlement_bank_account_id,source_status,metadata,source_business_key)
      values($1,$2,'Ejemplo','Emisor',$3,1000,'2026-02-10','deposited',$4,$5,$6,'Inactivo',$7,$3) returning id`,
      [entity,ar,original.check_number,lot,sourceRow,bank,{allocations:[{...original,source_document_id:source,source_row_id:sourceRow,receivable_id:ar}]}]);
    ids.push(id);
    if(i===3)continue;
    const receiptKey="facto-check-receivable:"+id+":"+ar;
    await entry(receiptKey,1000,"1.1.11","1.1.10",source);
    await db.query(`insert into accounting_receivable_allocations(receivable_id,check_id,journal_entry_id,amount_clp,allocated_on,status)
      select $1,$2,id,1000,'2026-02-10','confirmed' from accounting_journal_entries where idempotency_key=$3`,[ar,id,receiptKey]);
    await db.query("update accounting_receivables set paid_amount_clp=1000,status='paid' where id=$1",[ar]);
  }
  const originalBatch=await batch("COLLECTIONS","cut",1);
  await row(originalBatch,1,priorDoc);
  const before=await saldo("1.1.10");
  await entry("facto-current-state:"+originalBatch+":2026-02-10:ar-"+before+"-1:ap-0-0",before-1,"1.1.99","1.1.10");
  const sales=await batch("COLLECTIONS","recent",1,{coverage_to:"2026-02-10",receivables_complete:true,confirmed_at:"2026-02-10",receivables_documents:1});
  await row(sales,1,priorDoc);
  await db.query(`update accounting_import_batches set summary=jsonb_set(summary,'{coverage_to}',to_jsonb(current_date))
    where id=$1`,[sales]);
  await db.query(`update accounting_receivables set reported_source_batch_id=$1,reported_paid_amount_clp=2000,reported_balance_clp=1
    where document_number='99003'`,[sales]);
  const {id:manualId}=await single(`insert into accounting_checks(entity_id,customer_name,bank_name,check_number,amount_clp,received_on,due_on)
    values($1,'Ejemplo SpA','Emisor','7773',1000,'2026-02-10','2026-02-10') returning id`,[entity]);
  const deposit=await bankMove("multi","DEPOSITO CON DOCUMENTOS",3000);
  const advanceId=await bankMove("tef","TEF 11111111-1 EJEMPLO",1000);
  const standard=await bankMove("standard","DEPOSITO CON DOCUMENTOS",2000);
  const prior={checkId:ids[2],manualId,advanceId};
  const review=async({checks=ids,tx=deposit,key=null,link=prior,proof="Respaldo de prueba",who=actor}={})=>
    (await single("select accounting_review_check_deposit($1,$2,$3,$4,$5,$6,$7,$8,$9) res",
      [entity,who,lot,checks,tx,proof,link,link?sales:null,key])).res;
  await assert.rejects(review({who:"00000000-0000-4000-8000-000000000098"}),/autorizado/);
  assert.ok((await review({checks:[ids[0],ids[0]]})).blocked);
  assert.ok((await review({link:null})).blocked);
  assert.ok((await review({checks:ids.slice(0,2),link:null})).blocked);
  const ordinary=await review({checks:ids.slice(0,2),tx:standard,link:null});
  assert.equal(ordinary.blocked,undefined);
  const start=await count();
  const bankBefore=await saldo("1.1.02");
  const checksBefore=await saldo("1.1.11");
  const bridgeBefore=await saldo("1.1.99");
  const suspenseBefore=await saldo("2.1.99");
  await db.exec("begin");
  const simple=await review({checks:ids.slice(0,2),tx:standard,link:null,key:ordinary.reviewKey});
  assert.equal(simple.applied,true);
  assert.equal(await count(),start+1);
  assert.equal(await saldo("1.1.11"),checksBefore-2000);
  assert.equal(await saldo("1.1.99"),bridgeBefore);
  await db.exec("rollback");
  const preview=await review();
  assert.equal(preview.blocked,undefined);
  assert.equal(preview.prior.after,1);
  assert.equal(await count(),start);
  const key=preview.reviewKey;
  assert.ok((await review({key,proof:"Cambió el respaldo"})).blocked);
  await db.query("update accounting_bank_transactions set description='TEF 22222222-2 Otro' where id=$1",[advanceId]);
  assert.ok((await review({key})).blocked);
  await db.query("update accounting_bank_transactions set description='TEF 11111111-1 EJEMPLO' where id=$1",[advanceId]);
  const confirmedKey=(await review()).reviewKey;
  await db.exec("alter table accounting_audit_events add constraint test_abort check(action <> 'check.group_deposit')");
  await assert.rejects(review({key:confirmedKey}),/test_abort/);
  await db.exec("alter table accounting_audit_events drop constraint test_abort");
  assert.equal(await count(),start);
  assert.equal((await single("select status from accounting_checks where id=$1",[manualId])).status,"portfolio");
  const done=await review({key:confirmedKey});
  assert.equal(done.applied,true);
  assert.equal(await count(),start+3);
  assert.ok((await review({key:confirmedKey})).blocked);
  assert.equal(await saldo("1.1.10"),1);
  assert.equal(await saldo("1.1.02"),bankBefore);
  assert.equal(await saldo("1.1.11"),checksBefore-2000);
  assert.equal(await saldo("1.1.99"),bridgeBefore-2000);
  assert.equal(await saldo("2.1.99"),suspenseBefore+4000);
  assert.equal((await single("select count(*)::int n from accounting_checks where metadata->>'matched_bank_transaction_id'=$1",[deposit])).n,3);
  assert.equal((await single("select balance_clp::int n from accounting_receivables where document_number='99003'")).n,1);
  assert.equal((await single("select count(*)::int n from accounting_checks where id=any($1) and status='collected'",[ids])).n,3);
  assert.equal((await single("select status from accounting_checks where id=$1",[manualId])).status,"replaced");
  assert.equal((await single("select count(*)::int n from accounting_reconciliations where bank_transaction_id=any($1) and status='confirmed'",[[advanceId,deposit]])).n,2);
  console.log("Depósito agrupado, anticipo, saldo histórico, permisos, rollback y reintentos verificados.");
}
