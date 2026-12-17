import assert from "node:assert/strict";
import { checkPostingState, legacyCheckCandidates } from "../src/modules/accounting/checkPortfolio.ts";

export async function testLegacyChecks({db,entity,actor,bank,single,count,entry,read}) {
  await db.exec(await read("migrations/20261217210000_accounting_legacy_check_review.sql"));
  const {id:latest} = await single(`select id from accounting_import_batches where entity_id=$1 and source_type='CHECKS'
    and status='imported' order by created_at desc,id desc limit 1`,[entity]);
  const date = "2026-02-10", tax = "11111111-1";
  const batch = async (type,profile,n) => (await single(`insert into accounting_import_batches(
    entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,imported_by,created_at)
    values($1,$2,$3,$4,$3,'legacy:'||$3,$5,$5,$6,'2026-02-12') returning id`,
    [entity,type,profile,type==="CHECKS"?"partial":"imported",n,actor])).id;
  const row = async (batchId,i,data) => (await single(`insert into accounting_import_rows(batch_id,row_number,
    fingerprint,status,normalized_data) values($1,$2,$3,'imported',$4) returning id`,[batchId,i,"test:"+batchId+i,data])).id;
  const historical = await batch("CHECKS","facto_checks_banco_estado",3);
  const deposits = await batch("BANCO_ESTADO","banco_estado",1);
  const transfers = await batch("SCOTIABANK","scotiabank",2);
  await db.query("update accounting_bank_accounts set account_number_masked='prueba' where id=$1",[bank]);
  const account = async (institution,mask,active) => (await single(`insert into accounting_bank_accounts(
    entity_id,institution,account_name,account_number_masked,ledger_account_id,active)
    select entity_id,$1,$1,$2,ledger_account_id,$3 from accounting_bank_accounts where id=$4 returning id`,
    [institution,mask,active,bank])).id;
  const old = await account("BancoEstado","Pendiente cartola Facto",false);
  const scotia = await account("Scotiabank","prueba-tef",true);
  const cases=[];
  for (const i of [1,2,3]) {
    const amount=7000+10*i, credit=amount+(i===3?1:0), number="600"+i, folio="9800"+i;
    const {id:src}=await single(`insert into accounting_source_documents(entity_id,source_type,source_key,document_type,
      folio,counterpart_name,counterpart_tax_id,issued_on,total_amount,total_clp,status,data_quality)
      values($1,'FACTO',$2,'sales_invoice',$2,'Prueba',$3,$4,$5,$5,'validated','validated') returning id`,[entity,folio,tax,date,amount]);
    await entry("test:legacy:"+folio,amount,"1.1.10","4.1.01",src);
    const {id:ar}=await single(`insert into accounting_receivables(entity_id,source_document_id,customer_name,customer_tax_id,
      document_number,issued_on,original_amount,original_amount_clp,paid_amount_clp,status)
      values($1,$2,'Prueba',$3,$4,$5,$6,$6,$6,'paid') returning id`,[entity,src,tax,folio,date,amount]);
    const orig={kind:"check",issuer_bank:"Emisor",check_number:number,source_status:"Inactivo",received_on:date,due_on:date,
      source_document_number:folio,customer_tax_id:tax,amount_clp:amount,settlement_institution:"BancoEstado"};
    const item=await row(historical,i,orig);
    const {id:check}=await single(`insert into accounting_checks(entity_id,receivable_id,customer_name,bank_name,check_number,
      amount_clp,received_on,due_on,facto_collected_on,status,import_batch_id,source_row_id,settlement_bank_account_id,
      source_status,metadata,source_business_key)
      values($1,$2,'Prueba','Emisor',$3,$4,$5,$5,$5,'deposited',$6,$7,$8,'Inactivo',$9,$3) returning id`,
      [entity,ar,number,amount,date,historical,item,old,{allocations:[{...orig,source_row_id:item,receivable_id:ar}]}]);
    const key="facto-check-receivable:"+check+":"+ar;
    await entry(key,amount,"1.1.11","1.1.10",src);
    await db.query(`insert into accounting_receivable_allocations(receivable_id,check_id,journal_entry_id,amount_clp,
      allocated_on,status,created_by) select $1,$2,id,$3,$4,'confirmed',$5 from accounting_journal_entries where idempotency_key=$6`,
      [ar,check,amount,date,actor,key]);
    const replacement=i!==1, bid=replacement?transfers:deposits;
    const description=replacement?"TEF 11111111-1 PRUEBA":"DEPOSITO CON DOCUMENTOS";
    const raw={transaction_date:date,credit,debit:0,operation_number:number,currency:"CLP",description};
    const bankRow=await row(bid,i,raw);
    const {id:tx}=await single(`insert into accounting_bank_transactions(entity_id,bank_account_id,transaction_date,description,
      credit,amount,amount_clp,operation_number,import_batch_id,source_row_id,fingerprint)
      values($1,$2,$3,$4,$5,$5,$5,$6,$7,$8,'test:'||$6) returning id`,[entity,replacement?scotia:bank,date,description,credit,number,bid,bankRow]);
    await entry("bank-transaction:"+tx,credit,"1.1.02","2.1.99");
    cases.push({check,tx,replacement,amount,ar,item,raw,bankRow});
  }
  const review = async ({check,tx,replacement},key=null,proof="Respaldo de prueba") => (await single(
    "select accounting_review_legacy_check($1,$2,$3,$4,$5,$6,$7,$8) result",
    [entity,actor,latest,check,tx,replacement,proof,key])).result;
  const before=await count();
  const [dep,tef,partial]=cases;
  assert.ok((await review({...dep,replacement:true})).blocked);
  assert.ok((await review({...tef,replacement:false})).blocked);
  assert.ok((await review({...tef,tx:dep.tx})).blocked);
  const preview=await review(dep);
  assert.equal(preview.blocked,undefined);
  assert.ok((await review(dep,preview.reviewKey,"Otro respaldo")).blocked);
  await db.query("update accounting_bank_accounts set active=true where id=$1",[old]);
  assert.ok((await review(dep)).blocked);
  await db.query("update accounting_bank_accounts set active=false where id=$1",[old]);
  await db.query("update accounting_import_rows set normalized_data=$1 where id=$2",[{...tef.raw,credit:9999},tef.bankRow]);
  assert.ok((await review(tef)).blocked);
  await db.query("update accounting_import_rows set normalized_data=$1 where id=$2",[tef.raw,tef.bankRow]);
  await db.exec("alter table accounting_audit_events add constraint abort_legacy check(action <> 'check.reviewed_legacy')");
  await assert.rejects(review(dep,preview.reviewKey),/abort_legacy/);
  await db.exec("alter table accounting_audit_events drop constraint abort_legacy");
  assert.equal(await count(),before);
  for (const item of cases) {
    const preview=await review(item);
    assert.equal(preview.blocked,undefined);
    assert.deepEqual([preview.amount,preview.residual,preview.debit,preview.credit],[item.amount,item===partial?1:0,"2.1.99","1.1.11"]);
    assert.equal((await review(item,preview.reviewKey)).applied,true);
    assert.ok((await review(item,preview.reviewKey)).blocked);
    const state=await single(`select k.status,k.deposited_on is null as no_deposit,t.reconciliation_status bank,
      r.matched_amount_clp::int applied,ar.balance_clp::int saldo,k.settlement_bank_account_id as holding
      from accounting_checks k join accounting_receivables ar on ar.id=k.receivable_id
      join accounting_reconciliation_links l on l.target_id=k.id join accounting_reconciliations r on r.id=l.reconciliation_id
      join accounting_bank_transactions t on t.id=r.bank_transaction_id where k.id=$1`,[item.check]);
    assert.deepEqual(state,{status:item.replacement?"replaced":"collected",no_deposit:item.replacement,
      bank:item===partial?"partial":"matched",applied:item.amount,saldo:0,holding:old});
  }
  assert.equal(await count(),before+3);
  const k={receivable_id:1,settlement_bank_account_id:old,received_on:date,facto_collected_on:date,
    amount_clp:partial.amount,metadata:{allocations:[{source_document_number:"1"}]}};
  const t={...partial.raw,bank_account_id:scotia,amount_clp:partial.raw.credit,reconciliation_status:"unmatched"};
  const data={bankAccounts:[{id:old,institution:"BancoEstado",account_number_masked:"Pendiente cartola Facto",currency:"CLP",active:false},
    {id:scotia,institution:"Scotiabank",active:true,currency:"CLP"}],receivables:[{id:1,document_number:"1",customer_tax_id:tax}],
    bankTransactions:[t,{...t,description:"TEF 22222222-2 PRUEBA"},{...t,transaction_date:"2026-02-11"},{...t,credit:t.credit+1,amount_clp:t.credit+1}]};
  assert.deepEqual(legacyCheckCandidates(data,k,date,date),[t]);
  assert.match(checkPostingState({status:"replaced",metadata:{transfer_replacement:true}}).label,/transferencia/);
  console.log("Cheques históricos: depósito, reemplazo, peso pendiente, reversión e idempotencia verificados.");
}
