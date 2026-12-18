import assert from "node:assert/strict";

export async function testDepositReassignment({db, entity, actor, single, count, entry, read, row, tax, date, old}) {
  const routine = await read("repairs/reassign_verified_check_deposits.sql");
  const id = async (sql, args) => (await single(sql + " returning id", args)).id;
  const bank = await id(`insert into accounting_bank_accounts(entity_id,institution,account_name,
    account_number_masked,ledger_account_id,active) select entity_id,'BancoEstado','Test','test-repair',id,true
    from accounting_accounts where entity_id=$1 and code='1.1.03'`,[entity]);
  await db.query(`update accounting_bank_accounts set ledger_account_id=(
    select ledger_account_id from accounting_bank_accounts where id=$1) where id=$2`,[bank,old]);
  const batch = async (type,profile) => id(`insert into accounting_import_batches(entity_id,source_type,import_profile,
    status,file_name,file_hash,row_count,new_count,imported_by) values($1,$2,$3,'imported','test','fix-'||$3,6,6,$4)`,
    [entity,type,profile,actor]);
  const checks = await batch("CHECKS","facto_checks_banco_estado"), statement = await batch("BANCO_ESTADO","banco_estado");
  const items = [];
  for (const [i,amount,extra] of [[0,8000,1],[1,7000,1000],[2,3000,9],[3,4000,11],[4,9000,600]]) {
    const number="77"+i, credit=amount+extra, allocations=[];
    for (const part of i===1?[1,2]:[1]) {
      const value = i===1 ? amount/2 : amount;
      const folio = number+part;
      const src = await id(`insert into accounting_source_documents(entity_id,source_type,source_key,document_type,
        folio,counterpart_name,counterpart_tax_id,issued_on,total_amount,total_clp,status,data_quality)
        values($1,'FACTO',$2,'sales_invoice',$2,'Test',$3,$4,$5,$5,'validated','validated')`,[entity,folio,tax,date,value]);
      await entry("test:repair:"+folio,value,"1.1.10","4.1.01",src);
      const ar = await id(`insert into accounting_receivables(entity_id,source_document_id,customer_name,customer_tax_id,
        document_number,issued_on,original_amount,original_amount_clp,paid_amount_clp,status)
        values($1,$2,'Test',$3,$4,$5,$6,$6,$6,'paid')`,[entity,src,tax,folio,date,value]);
      const raw={kind:"check",issuer_bank:"Test",check_number:number,source_status:"Inactivo",received_on:date,due_on:date,
        source_document_number:folio,customer_tax_id:tax,amount_clp:value,settlement_institution:"BancoEstado"};
      const ref=await row(checks,i*2+part,raw);
      allocations.push({...raw,receivable_id:ar,source_document_id:src,source_row_id:ref});
    }
    const check = await id(`insert into accounting_checks(entity_id,receivable_id,customer_name,bank_name,check_number,
      amount_clp,received_on,due_on,facto_collected_on,status,import_batch_id,source_row_id,settlement_bank_account_id,
      source_status,metadata,source_business_key) values($1,$2,'Test','Test',$3,$4,$5,$5,$5,'deposited',$6,$7,$8,'Inactivo',$9,$3)`,
      [entity,allocations[0].receivable_id,number,amount,date,checks,allocations[0].source_row_id,old,{allocations}]);
    for (const a of allocations) {
      const key="facto-check-receivable:"+check+":"+a.receivable_id;
      await entry(key,a.amount_clp,"1.1.11","1.1.10",a.source_document_id);
      await db.query(`insert into accounting_receivable_allocations(receivable_id,check_id,journal_entry_id,amount_clp,
        allocated_on,status,created_by) select $1,$2,id,$3,$4,'confirmed',$5 from accounting_journal_entries where idempotency_key=$6`,
        [a.receivable_id,check,a.amount_clp,date,actor,key]);
    }
    const desc = "DEPOSITO CON DOCUMENTOS";
    const source=await row(statement,i+1,{transaction_date:date,credit,debit:0,operation_number:number,currency:"CLP",description:desc});
    const tx=await id(`insert into accounting_bank_transactions(entity_id,bank_account_id,transaction_date,description,
      credit,amount,amount_clp,operation_number,import_batch_id,source_row_id,fingerprint)
      values($1,$2,$3,$4,$5,$5,$5,$6,$7,$8,'repair:'||$6)`,[entity,bank,date,desc,credit,number,statement,source]);
    await entry("bank-transaction:"+tx,credit,"1.1.03","2.1.99");
    items.push({check_id:check,deposit_id:tx,number,operation:number,amount,credit,date,late_receipt:false,
      folios:allocations.map(a=>a.source_document_number).join(",")});
  }
  const recon=await id(`insert into accounting_reconciliations(entity_id,bank_transaction_id,status,confidence,
    matched_amount_clp,explanation) values($1,$2,'confirmed','exact',8000,'Test')`,[entity,items[1].deposit_id]);
  await db.query(`insert into accounting_reconciliation_links(reconciliation_id,target_type,target_id,allocated_amount_clp)
    values($1,'check',$2,8000)`,[recon,items[0].check_id]);
  await db.query("update accounting_bank_transactions set reconciliation_status='matched' where id=$1",[items[1].deposit_id]);
  await db.query(`update accounting_checks set status='collected',bank_evidence_status='matched',deposited_on=$2,
    metadata=metadata||jsonb_build_object('matched_bank_transaction_id',$3::uuid,'bank_match_rule','exact')
    where id=$1`,[items[0].check_id,date,items[1].deposit_id]);
  const key="bank-reconciliation:"+recon;
  await entry(key,8000,"2.1.99","1.1.11");
  const journal=()=>single("select entry_number::int n,status from accounting_journal_entries where idempotency_key=$1",[key]);
  const original=(await journal()).n;
  const expected={applied:false,count:5,date,gross:32621,amount:31000,unallocated:1621,net:23000,reverses:original};
  const plan={entity,cutoff:date,original,items,expected};
  // Timestamp serialization in the private backup and the repair must both use UTC.
  await db.exec("set time zone 'UTC'");
  const query=routine.slice(routine.indexOf("with pairs as"),routine.indexOf(" into snapshot;"))
    .replaceAll(/\borg\b/g,"$1::uuid").replaceAll(/\bcutoff\b/g,"$2::date")
    .replaceAll(/\boriginal_no\b/g,"$3::bigint").replaceAll(/\bitems\b/g,"$4::jsonb->'items'");
  const {hash}=await single(`select encode(sha256(convert_to((${query})::text||chr(10)||$4::jsonb::text,'UTF8')),'hex') hash`,
    [entity,date,original,plan]);
  await db.exec(routine.replaceAll("__REVIEW_SHA256__",hash));
  const call=async (apply,p=plan)=>(await single("select accounting_reassign_verified_deposits($1,$2) result",[p,apply])).result;
  const before=await count();
  assert.equal((await single(`select has_function_privilege('authenticated',
    'accounting_reassign_verified_deposits(jsonb,boolean)','EXECUTE') permitted`)).permitted,false);
  assert.deepEqual(await call(false),expected);
  await assert.rejects(call(true,{...plan,items:[items[0],...items.slice(0,4)]}),/Alcance/);
  await assert.rejects(call(true,{...plan,cutoff:"2026-02-11"}),/Respaldo/);
  await db.exec(`create function test_repair_failure() returns trigger language plpgsql as $$
    begin if new.action='check.reassigned_deposit' then raise exception 'falla simulada'; end if; return new; end; $$;
    create trigger test_repair_failure before insert on accounting_audit_events for each row execute function test_repair_failure();`);
  await assert.rejects(call(true),/falla simulada/);
  assert.equal((await journal()).status,"posted");
  assert.equal(await count(),before);
  await db.exec("drop trigger test_repair_failure on accounting_audit_events");
  const result=await call(true);
  assert.equal(result.applied,true);
  assert.equal(result.entries.length,6);
  assert.equal((await journal()).status,"reversed");
  assert.equal((await single(`select previous_value->>'match_rule' rule from accounting_audit_events
    where action='check.reassigned_deposit' and entity_id_text=$1`,[items[0].check_id])).rule,"exact");
  await assert.rejects(call(true),/Respaldo/);
  assert.equal(await count(),before+6);
  const links=await single(`select count(*)::int n,sum(t.credit-l.allocated_amount_clp)::int leftover
    from accounting_bank_transactions t join accounting_reconciliations r on r.bank_transaction_id=t.id
    join accounting_reconciliation_links l on l.reconciliation_id=r.id
    join accounting_checks k on k.id=l.target_id and k.metadata->>'matched_bank_transaction_id'=t.id::text
    where t.import_batch_id=$1 and t.reconciliation_status='partial' and k.status='collected'
      and r.status='confirmed' and l.allocated_amount_clp=k.amount_clp`,[statement]);
  assert.deepEqual(links,{n:5,leftover:1621});
  await db.exec("reset time zone");
  console.log("Reasignación: alcance, doble factura, reversa, atomicidad, abonos parciales e idempotencia verificados.");
}
