import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkPostingState, checkDepositCandidates } from "../src/modules/accounting/checkPortfolio.ts";

export async function testCheckReview(db, entity, actor, bank) {
  const read = path => readFile(new URL("../supabase/" + path, import.meta.url), "utf8");
  await db.exec(await read("accounting_facto_sync_safety.sql"));
  await db.exec(await read("migrations/20261216170000_accounting_facto_check_review.sql"));
  const single = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  const count = async () => (await single("select count(*)::int n from accounting_journal_entries")).n;
  const { id: batch } = await single(`
    insert into accounting_import_batches(entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,imported_by,created_at)
    values($1,'CHECKS','facto_checks_banco_estado','imported','test.xlsx','checks-test',2,2,$2,now()+interval '1 second') returning id`, [entity,actor]);
  const { id: sales } = await single(`
    insert into accounting_import_batches(entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,imported_by,summary)
    values($1,'COLLECTIONS','facto_unpaid_documents','imported','test.xlsx','sales-test',1,1,$2,
    jsonb_build_object('coverage_to',current_date,'confirmed_at',now(),'receivables_documents',1,'receivables_complete',true)) returning id`, [entity,actor]);
  const { id: invoice } = await single(`
    insert into accounting_source_documents(entity_id,source_type,source_key,document_type,folio,counterpart_name,counterpart_tax_id,issued_on,total_amount,total_clp,status,data_quality)
    values($1,'FACTO','test:check','sales_invoice','91001','Prueba','11111111-1','2026-02-10',10000,10000,'posted','validated') returning id`, [entity]);
  const checks = [];
  for (const n of [1,2]) {
    const number = "888" + n;
    const original = {kind:"check", check_number:number, issuer_bank:"Prueba", source_status:"Activo", received_on:"2030-01-02",
      amount_clp:5000, source_document_number:"91001",customer_tax_id:"11111111-1"};
    const {id:row} = await single(`insert into accounting_import_rows(batch_id,row_number,fingerprint,status,normalized_data)
      values($1,$2,$3,'imported',$4) returning id`,[batch,n,number,original]);
    const metadata = {allocations:[{...original,source_document_id:invoice,source_row_id:row}]};
    const {id} = await single(`insert into accounting_checks(entity_id,customer_name,bank_name,check_number,amount_clp,
       received_on,import_batch_id,source_row_id,settlement_bank_account_id,source_status,metadata,source_business_key)
       values($1,'Prueba','Prueba',$2,5000,'2030-01-02',$3,$4,$5,'Activo',$6,$2) returning id`,[entity,number,batch,row,bank,metadata]);
    checks.push(id);
  }
  const entry = async (key,amount,debit,credit,src) => {
    const account = async code => (await single("select id from accounting_accounts where entity_id=$1 and code=$2",[entity,code])).id;
    const payload = {entity_id:entity,entry_date:"2026-02-10",description:"Prueba cheque",idempotency_key:key,
      lines:[{account_id:await account(debit),debit_clp:amount},{account_id:await account(credit),credit_clp:amount}]};
    const {id} = await single("select accounting_create_journal_entry($1,$2) id",[payload,actor]);
    if (src) await db.query("update accounting_journal_entries set source_document_id=$2 where id=$1",[id,src]);
    await db.query("select accounting_post_journal_entry($1)",[id]);
  };
  await entry("invoice:check",10000,"1.1.10","4.1.01",invoice);
  const review = async ({check=checks[0],key=null,deposit=null,date=deposit?null:"2026-02-10",proof="Recibo de prueba",user=actor}={}) =>
    (await single("select accounting_review_facto_check($1,$2,$3,$4,$5,$6,$7,$8,$9) result",
      [entity,user,batch,check,sales,date,deposit,proof,key])).result;
  const before = await count();
  await assert.rejects(review({user:"00000000-0000-4000-8000-000000000098"}),/autorizado/);
  assert.ok((await review({date:"2030-01-02"})).blocked);
  assert.ok((await review({date:"2026-02-09"})).blocked);
  assert.ok((await review({proof:""})).blocked);
  const preview = await review();
  assert.equal(preview.blocked,undefined);
  assert.deepEqual([preview.before,preview.after,preview.debit,preview.credit,preview.createAuxiliary],[10000,5000,"1.1.11","1.1.10",true]);
  const stale = await review({check:checks[1]});
  assert.ok((await review({key:preview.reviewKey,proof:"Otro comprobante"})).blocked);
  assert.equal(await count(),before);

  // A failure after journal posting must also roll back the auxiliary and journal.
  await db.exec("alter table accounting_audit_events add constraint test_abort check(action <> 'check.reviewed_receipt')");
  await assert.rejects(review({key:preview.reviewKey}), /test_abort/);
  await db.exec("alter table accounting_audit_events drop constraint test_abort");
  assert.equal(await count(),before);
  assert.equal(await single("select id from accounting_receivables where source_document_id=$1",[invoice]),undefined);
  assert.equal((await review({key:preview.reviewKey})).applied,true);
  assert.ok((await review({key:preview.reviewKey})).blocked);
  assert.ok((await review({check:checks[1],key:stale.reviewKey})).blocked);
  const next=await review({check:checks[1]});
  assert.equal(next.after,0);
  assert.equal((await review({check:checks[1],key:next.reviewKey})).applied,true);
  assert.equal(await count(),before+2);
  const {id:deposit} = await single(`insert into accounting_bank_transactions(entity_id,bank_account_id,transaction_date,description,credit,amount,amount_clp,fingerprint)
      values($1,$2,'2026-02-10','DEPOSITO CON DOCUMENTOS',5000,5000,5000,'test:deposit') returning id`,[entity,bank]);
  assert.ok((await review({deposit})).blocked);
  await db.query(`update accounting_checks set source_status='Inactivo',status='deposited' where id=$1`,[checks[0]]);
  await db.query(`update accounting_import_rows set normalized_data=normalized_data||'{"source_status":"Inactivo"}'
    where id=(select source_row_id from accounting_checks where id=$1)`,[checks[0]]);
  assert.ok((await review({deposit})).blocked);
  await entry("bank-transaction:"+deposit,5000,"1.1.02","2.1.99");
  const bankReview=await review({deposit});
  assert.deepEqual([bankReview.blocked,bankReview.debit,bankReview.credit],[undefined,"2.1.99","1.1.11"]);
  assert.equal((await review({deposit,key:bankReview.reviewKey})).applied,true);
  assert.ok((await review({deposit,key:bankReview.reviewKey})).blocked);
  assert.equal(await count(),before+4);
  assert.equal((await single("select balance_clp::int n from accounting_receivables where source_document_id=$1",[invoice])).n,0);
  assert.equal((await single("select bank_evidence_status from accounting_checks where id=$1",[checks[0]])).bank_evidence_status,"matched");
  const check = {import_batch_id:batch,receipts:[],settlement_bank_account_id:bank,amount_clp:5000,
    source_status:"Activo",status:"portfolio",bank_evidence_status:"pending",metadata:{allocations:[{source_document_id:invoice}]}};
  assert.equal(checkPostingState(check).action,"receipt");
  check.receipts.push({status:"confirmed",amount_clp:5000,entry:{entry_number:1,status:"posted"}});
  assert.equal(checkPostingState(check).action,undefined);
  check.status="deposited"; check.source_status="Inactivo";
  assert.equal(checkPostingState(check).action,"deposit");
  const candidate={transaction_date:"2026-02-10",currency:"CLP",bank_account_id:bank,description:"Depósito con documentos",
    amount_clp:5000,credit:5000,debit:0,reconciliation_status:"unmatched"};
  assert.deepEqual(checkDepositCandidates([candidate,{...candidate,description:"TEF"},{...candidate,credit:5500},
    {...candidate,reconciliation_status:"matched"}],check,"2026-02-10","2026-02-11"),[candidate]);
  console.log("Cheques: recepción, reintentos, reversión íntegra y depósito sin duplicar verificados.");
  const { testGroupedDeposit } = await import("./test-grouped-deposit.mjs");
  await testGroupedDeposit({ db, entity, actor, bank, single, count, entry, read });
  const { testLegacyChecks } = await import("./test-legacy-checks.mjs");
  await testLegacyChecks({ db, entity, actor, bank, single, count, entry, read });
}
