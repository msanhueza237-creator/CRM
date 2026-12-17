import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { assertReceiptScope, buildReceivablesControl, receiptReview } from "../supabase/functions/accounting-center/receivables-control.ts";

const from = "2026-01-01", to = "2026-12-15", cutoff = "2026-12-14", issued = "2026-11-20";
const tax = "12345678-5";
const doc = { id: "d", external_id: "e", folio: "123", document_type: "sales_invoice", counterpart_tax_id: tax,
  issued_on: issued, data_quality: "validated", currency: "CLP", total_clp: 200 };
const detail = { document_id: "e", document_number: "123", document_type: "sales_invoice", tax_id: tax, issued_on: issued,
  currency: "CLP", original_amount: 200, observed_amount: 100, reported_paid_amount: 100 };
const snapshot = { mode: "facto_excel", authoritative: true, portfolio_complete: true, coverage_from: from,
  as_of: cutoff, observed_amount: 100, documents: 1, documents_detail: [detail] };
const line = (key, n, date, source, status = "posted") => ({ debit_clp: Math.max(n,0), credit_clp: Math.max(-n,0),
  accounting_journal_entries: { source_document_id: source, entry_date: date, status, idempotency_key: key } });
const invoice = line("sale",200,issued,"d");
const data = { from,to,account:"1.1.10",snapshot,documents:[doc],lines:[invoice,line("other",50,to,null)],
  receivables:[],links:[],checks:[],deposits:[] };
const run = changes => buildReceivablesControl({...data,...changes});
assert.equal(run().ledger,250);
assert.deepEqual(run().compared,{cutoff,batchId:"",amount:100,count:1,ledger:200,difference:100});
for (const change of [{ coverage_from: issued },{as_of:"2026-12-16"},{authoritative:false},{portfolio_complete:false},
  {observed_amount:99},{documents:2},{documents_detail:[]},{documents_detail:[detail,detail],documents:2,observed_amount:200},
  ...[{tax_id:"000"},{issued_on:to},{currency:"USD"},{document_id:"other"},{reported_paid_amount:99}]
    .map(fields=>({documents_detail:[{...detail,...fields}]}))]) {
  assert.equal(run({snapshot:{...snapshot,...change}}).compared,null);
}
assert.equal(run({documents:[doc,{...doc,id:"d2"}]}).compared,null);
assert.equal(run({lines:[]}).issues[0].kind,"document");
assert.match(run({lines:[line("cancel",200,issued,"d","reversed")]}).issues[0].detail,/reversado/);
assert.equal(run({documents:[{...doc,document_type:"sales_credit_note"}],lines:[]}).issues[0].folio,"NC 123");

const bank = { id:"b",transaction_date:cutoff,description:"TEF 12345678-5",amount_clp:200,currency:"CLP",reconciliation_status:"unmatched" };
const target = { id:"a",source_document_id:"d",document_number:"123",customer_tax_id:tax,issued_on:issued,
  paid_amount_clp:0,reported_balance_clp:0,reported_paid_amount_clp:200,currency:"CLP",original_amount_clp:200,status:"paid",
  reported_source_batch_id:"batch" };
const check = { check_number:"8",status:"portfolio",received_on:issued,due_on:"2027-01-08",bank_evidence_status:"pending",
  metadata:{allocations:[{source_document_id:"d",amount_clp:200}]} };
const current = { snapshot:{...snapshot,documents:0,documents_detail:[],observed_amount:0},receivables:[target],deposits:[bank] };
const candidates = changes => run({...current,...changes}).issues.filter(i=>i.kind==="candidate");
assert.equal(candidates()[0].transactionId,"b");
assert.equal(candidates({receivables:[]})[0].transactionId,undefined);
assert.equal(candidates({deposits:[bank,{...bank,reconciliation_status:"ignored"}]}).length,1);
for (const changes of [{checks:[check]},{deposits:[bank,bank]},{deposits:[{...bank,amount_clp:199}]},
  {deposits:[{...bank,description:"TEF sin identidad"}]},{deposits:[{...bank,currency:"USD"}]},
  {lines:[invoice,line("facto-current-state:test",-50,issued,null)]},
  {documents:[doc,{...doc,id:"nc",document_type:"sales_credit_note",references:[{reference_number:123}]}]}])
  assert.equal(candidates(changes).length,0);
const rec = {id:"r",status:"confirmed",matched_amount_clp:200,accounting_bank_transactions:{...bank,reconciliation_status:"matched"}};
const links = [{target_id:"a",allocated_amount_clp:200,accounting_reconciliations:rec}];
const issues = changes => run({...current,links,...changes}).issues.filter(i=>i.kind==="bank");
assert.equal(issues()[0].reconciliationId,"r");
assert.equal(issues({checks:[check]})[0].reconciliationId,undefined);
assert.equal(issues({lines:[invoice,line("bank-reconciliation:r",-200,cutoff,"d")]}).length,0);
assert.equal(issues({lines:[invoice,line("bank-reconciliation:r",-200,cutoff,"d","reversed")]})[0].reconciliationId,undefined);
const cut=line("facto-current-state:old",-200,cutoff,null);
cut.accounting_journal_entries.id="snap";
const bridge={...line("bank-reconciliation:r",-200,cutoff,"d"),metadata:{snapshot_id:"snap",bank_transaction_id:"b",deposit_group:"group"}};
const group={lines:[invoice,cut],bridgeLines:[bridge],checks:[{status:"collected",bank_evidence_status:"matched",receivable_id:"a",metadata:{deposit_group:"group"}}]};
assert.equal(issues(group).length,0);
assert.equal(issues({...group,checks:[]}).length,1);
assert.equal(issues({...group,bridgeLines:[{...bridge,credit_clp:199}]}).length,1);
assert.equal(issues({...group,bridgeLines:[{...bridge,accounting_journal_entries:{...bridge.accounting_journal_entries,status:"reversed"}}]}).length,1);
assert.throws(()=>assertReceiptScope([target],[check],null));
assert.throws(()=>assertReceiptScope([target],[],issued));
assert.doesNotThrow(()=>assertReceiptScope([target],[],from));

const paid = {...target,paid_amount_clp:200};
const allocation = {status:"confirmed",bank_transaction_id:"b",receivable_id:"a",allocated_on:cutoff,amount_clp:200};
const sale = {status:"posted",entry_number:1,currency:"CLP",source_document_id:"d",entry_date:issued,
  accounting_journal_lines:[{account_id:"ar",debit_clp:200,credit_clp:0}]};
const stage = {status:"posted",entry_number:2,currency:"CLP",entry_date:cutoff,accounting_journal_lines:[
  {account_id:"bank",debit_clp:200,credit_clp:0},{account_id:"temp",credit_clp:200,debit_clp:0}]};
const review = (opts={}) => receiptReview({...rec,...opts.rec},{...paid,...opts.paid},{...allocation,...opts.allocation},
  {...sale,...opts.sale},{...stage,...opts.stage},200,{client:"ar",suspense:"temp",bank:"bank"},cutoff);
assert.equal(review().amount,200);
assert.notEqual(review().reviewKey,review({stage:{id:"different"}}).reviewKey);
for(const invalid of [{paid:{customer_tax_id:"99"}},{paid:{reported_balance_clp:null}},{paid:{paid_amount_clp:199}},
  {rec:{status:"reversed"}},{rec:{accounting_bank_transactions:{...rec.accounting_bank_transactions,description:"DEPOSITO"}}},
  {allocation:{journal_entry_id:"already"}},{allocation:{check_id:"ch"}},{allocation:{allocated_on:to}},
  {sale:{status:"reversed"}},{stage:{status:"reversed"}},{stage:{accounting_journal_lines:[]}}])assert.throws(()=>review(invalid));

// Run the real service with isolated storage, never a live session or an HTTP call.
const source = await readFile("supabase/functions/accounting-center/index.ts","utf8");
const scope = source.slice(source.indexOf("async function receiptTargets("), source.indexOf("async function postConfirmedReconciliation("));
const compiled = ts.transpileModule(scope,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const writes=[];
let saved=false;
const original={...sale,id:"sale",idempotency_key:"facto-document:d"};
const deposit={...stage,id:"stage",idempotency_key:"bank-transaction:b"};
const bankRec={...rec,entity_id:"e",accounting_bank_transactions:{...rec.accounting_bank_transactions,bank_account_id:"ba"}};
let activeChecks=[];
const accounts=new Map([["receivables","ar"],["suspense_liability","temp"]]);
const savedEntry={entry_date:cutoff,entry_number:3,status:"posted",source_document_id:"d",idempotency_key:"bank-reconciliation:r",
  accounting_journal_lines:[{account_id:"temp",debit_clp:200,credit_clp:0},{account_id:"ar",credit_clp:200,debit_clp:0}]};
async function read(_,path) {
  switch(path.split("?")[0]) {
    case "accounting_reconciliations":return [bankRec];
    case "accounting_reconciliation_links":return [{target_id:"a",target_type:"receivable",allocated_amount_clp:200}];
    case "accounting_checks":return activeChecks;
    case "accounting_receivables":return [paid];
    case "accounting_receivable_allocations":return [allocation];
    case "accounting_source_documents":return [doc];
    case "accounting_journal_entries":
      if(path.includes("facto-current-state"))return [];
      if(path.includes("&id=eq.saved"))return [savedEntry];
      return saved?[original,deposit,savedEntry]:[original,deposit];
    case "accounting_accounts":return [{id:"ar",code:"1.1.10"},{id:"temp",code:"2.1.99"}];
    default:throw new Error(path);
  }
}
const deps={requiredUuid:x=>x,selectRows:read,selectAllRows:read,asObject:x=>x,assertReceiptScope,receiptReview,
  HttpError:class extends Error{constructor(_,message){super(message);}},
  readReceivablesControl:async()=>({from,compared:{cutoff,batchId:"batch"},issues:[{id:"d",reconciliationId:"r"}]}),
  postingContext:async()=>({accounts,periods:[{status:"open",id:"period"}],bankLedgerById:new Map([["ba","bank"]])}),
  postingAccount:(map,key)=>map.get(key),periodForDate:periods=>periods[0].id,
  postingLine:(map,key,debit,credit)=>({accountId:map.get(key),debit,credit}),
  postAutomatedEntry:async(_,profile,payload)=>{writes.push(payload);saved=true;return {id:"saved"};}
};
const service=new Function(...Object.keys(deps),compiled+"; return reviewConfirmedReceipt")(...Object.values(deps));
const call=options=>service({}, {}, {entityId:"e",reconciliationId:"r",...options});
const {preview}=await call({preview:true});
assert.equal(preview.amount,200);
const confirm={confirmed:true,reviewKey:preview.reviewKey};
await assert.rejects(call({reviewKey:preview.reviewKey}));
await assert.rejects(call({...confirm,reviewKey:"stale"}));
activeChecks=[check];
await assert.rejects(call(confirm));
activeChecks=[];
assert.equal(writes.length,0);
assert.equal((await call(confirm)).entryNumber,3);
await assert.rejects(call(confirm));
assert.equal(writes.length,1);
assert.equal(writes[0].idempotencyKey,"bank-reconciliation:r");
assert.deepEqual(writes[0].lines,[{accountId:"temp",debit:200,credit:0},{accountId:"ar",debit:0,credit:200}]);
assert.match(source,/route === "reconciliation\/receipt-review"[\s\S]{0,150}requirePermission\(profile, "post"\)[\s\S]{0,80}requirePermission\(profile, "reconcile"\)/);
const rpcCalls=[];
const batch=new Function(...Object.keys(deps),"rpc",compiled+"; return reviewedReceipts")(
  ...Object.values(deps),async(_,fn,body)=>rpcCalls.push({fn,body}));
const request=options=>batch({}, {id:"actor"}, {entityId:"e",batchId:"batch",...options});
const key="a".repeat(64);
await assert.rejects(request({confirmed:true}));
await assert.rejects(request({reviewKey:key}));
await assert.rejects(request({confirmed:true,reviewKey:"stale"}));
await assert.rejects(request({preview:true,confirmed:true,reviewKey:key}));
await assert.rejects(request({preview:true,batchId:"old"}));
assert.equal(rpcCalls.length,0);
await request({preview:true,actor:"other",amount:1000});
await request({confirmed:true,reviewKey:key});
assert.deepEqual(rpcCalls,[null,key].map(p_key=>({fn:"accounting_reviewed_receipts",
  body:{p_entity:"e",p_actor:"actor",p_batch:"batch",p_key}})));
const route=source.slice(source.indexOf('route === "reconciliation/reviewed-batch"'),source.indexOf('route === "reconciliation/receipt-review"'));
assert.ok(route.includes('profile.role !== "administrador"') && route.includes('requirePermission(profile, "post")')
  && route.includes('requirePermission(profile, "reconcile")'));
console.log("OK: cartera, períodos, cheques, ajustes, reversas, confirmación, asiento único, lote y reintentos.");
