import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { MP_RELEASE_PROFILE, planReleaseImport, buildReleaseTransactions, verifyReleaseTransactions } from "../supabase/functions/accounting-center/mercado-pago-import.ts";
const report = { id:"123",userId:"456",accountId:"789",fileName:"fixture.csv",beginDate:"2026-12-01T03:00:00Z",endDate:"2026-12-11T02:59:59Z",status:"enabled",currency:"CLP" };
const row = (key, amount=100, description="payment") => ({ eventKey:key,rowNumber:Number(key)+2,instant:`2026-12-02T10:00:0${key}Z`,date:"2026-12-02",sourceId:`source${key}`,description,credit:Math.max(0,amount),debit:Math.max(0,-amount),amount,balance:1000+amount,kind:description.startsWith("reserve_")?"reserve":description==="payout"?"withdrawal":"movement",comparison:"new" });
const review = (rows=[row("1"),row("2",-50,"payout"),row("3",-50,"reserve_for_payout")]) => ({ report,hash:"a".repeat(64),evidencePath:"fixture.csv",balanced:true,difference:0,errors:[],rows,closing:1000 });
const context = () => ({ entityId:"entity",bankAccountId:"account",existing:[{id:"historic",transaction_date:"2026-05-19",amount:25,currency:"CLP",operation_number:"old",metadata:{},reconciliation_status:"matched"}],periods:[{id:"period",starts_on:"2026-01-01",ends_on:"2026-12-31",status:"open"}] });
test("only verified new ordinary movements are registered; no reserve, balance or journal", async()=>{
  const r=review(),c=context(),p=await planReleaseImport(r,c), before=JSON.stringify(c);
  assert.equal(p.counts.new,2); assert.equal(p.counts.reserve,1); assert.equal(p.credits,100);assert.equal(p.debits,50);
  const saved=buildReleaseTransactions(r,p,c.entityId,"batch","admin");
  assert.equal(saved.length,2); assert.ok(saved.every(t=>t.balance===null&&t.reconciliation_status==="unmatched"&&t.metadata.manual_reconciliation_required));
  assert.ok(saved.every(t=>t.metadata.import_profile===MP_RELEASE_PROFILE));assert.equal(JSON.stringify(c),before);
  verifyReleaseTransactions(r,p,{...c,existing:[...c.existing,...saved]});
  const again=await planReleaseImport(r,{...c,existing:[...c.existing,...saved]});assert.equal(again.counts.new,0);assert.equal(again.counts.registered,2);
});
test("historical coverage protects changed IDs, commissions and split movements",async()=>{
  const r=review([row("1"),row("2")]);r.rows[0].date="2026-04-13";r.rows[1].date="2026-05-19";
  const p=await planReleaseImport(r,context());assert.equal(p.counts.historical,2);assert.equal(p.counts.new,0);
});
test("date/amount or reused IDs are held, never silently treated as exact duplicates",async()=>{
  const c=context(),r=review([row("1"),row("2")]);c.existing.push({id:"candidate",transaction_date:"2026-05-19",operation_number:"source1",amount:99,currency:"CLP"});
  const p=await planReleaseImport(r,c);assert.equal(p.counts.review,1);assert.equal(p.counts.registered,0);assert.equal(p.counts.new,1);
});
test("same-day legacy coverage excludes amount-only candidates",async()=>{
  const c=context(),r=review([row("1")]);c.existing.push({id:"candidate",transaction_date:"2026-12-02",operation_number:"different",amount:100,currency:"CLP"});
  assert.equal((await planReleaseImport(r,c)).counts.historical,1);
});
test("closed, missing or overlapping periods cannot be applied",async()=>{
  for(const periods of [[],[{starts_on:"2026-01-01",ends_on:"2026-12-31",status:"closed"}],[...context().periods,...context().periods]]){
    const p=await planReleaseImport(review([row("1")]),{...context(),periods});assert.equal(p.counts.period,1);assert.equal(p.counts.new,0);
  }
});
test("unknown concepts and invalid reports are blocked",async()=>{
  assert.equal((await planReleaseImport(review([row("1",100,"new_provider_type")]),context())).counts.unsupported,1);
  const r={...review(),balanced:false,difference:1};const p=await planReleaseImport(r,context());assert.ok(p.errors.length);assert.throws(()=>buildReleaseTransactions(r,p,"entity","batch","admin"));
});
test("overlapping reports deduplicate independently from metadata and report ID",async()=>{
  const c=context(),r=review([row("1")]),p=await planReleaseImport(r,c);c.existing.push(...buildReleaseTransactions(r,p,"entity","first","admin"));
  const later={...r,hash:"b".repeat(64),report:{...report,id:"124"},rows:r.rows.map(value=>({...value,eventKey:"changed-metadata"}))};
  assert.equal((await planReleaseImport(later,c)).counts.registered,1);
});
test("ambiguous core identity and modified persisted amounts fail closed",async()=>{
  const c=context(),r=review([row("1")]),p=await planReleaseImport(r,c);
  const saved=buildReleaseTransactions(r,p,"entity","batch","admin");saved[0].amount=99;c.existing.push(...saved);
  assert.ok((await planReleaseImport(r,c)).errors.length);assert.throws(()=>verifyReleaseTransactions(r,p,c));
  const repeated={...r,rows:[r.rows[0],{...r.rows[0],eventKey:"different"}]};assert.ok((await planReleaseImport(repeated,context())).errors.length);
});
test("preview key changes for changed source, period, account or historical status",async()=>{
  const r=review(),c=context(),original=(await planReleaseImport(r,c)).key;
  for(const changed of [{...c,bankAccountId:"other"},{...c,periods:[]},{...c,existing:c.existing.map(value=>({...value,reconciliation_status:"ignored"}))}])assert.notEqual((await planReleaseImport(r,changed)).key,original);
  assert.notEqual((await planReleaseImport({...r,hash:"c".repeat(64)},c)).key,original);
});

const source=await readFile(new URL("../supabase/functions/accounting-center/index.ts",import.meta.url),"utf8");
const tree=ts.createSourceFile("index.ts",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const fn=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==="applyMercadoPagoRelease");
const code=ts.transpileModule(fn.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
class HttpError extends Error {constructor(status,message){super(message);this.status=status;}}
function harness({failVerify=false,changeAfterClaim=false,failBeforeBank=false}={}){
  const c=context(),tables={accounting_import_batches:[],accounting_import_rows:[],accounting_bank_transactions:c.existing,accounting_audit_events:[]};let reads=0;
  const deps={MP_RELEASE_PROFILE,planReleaseImport,buildReleaseTransactions,verifyReleaseTransactions,HttpError,requiredText:v=>String(v||""),
    mercadoPagoImportContext:async()=>{reads++;if(changeAfterClaim&&reads===2)c.periods[0].status="closed";if(failVerify&&reads===3)throw Error("read failed");return structuredClone(c);},
    selectRows:async(_rest,query)=>tables[query.split("?")[0]],
    upsertRows:async(_rest,table,rows,conflict,ignore)=>{assert.equal(ignore,true);if(failBeforeBank&&table==="accounting_bank_transactions")throw Error("write failed");const keys=conflict.split(","),created=[];for(const row of rows){if(!tables[table].some(old=>keys.every(key=>old[key]===row[key]))){const saved={...row,id:`${table}-${tables[table].length}`};tables[table].push(saved);created.push(saved);}}return structuredClone(created);},
    insertRows:async(_rest,table,rows)=>{assert.equal(table,"accounting_audit_events");tables[table].push(...structuredClone(rows));return rows;},
    patchRows:async(_rest,table,filter,patch)=>{assert.ok(!table.includes("bank_transactions"));const matched=tables[table].filter(row=>table==="accounting_import_batches"?row.id===filter.split("&")[0].slice(6)&&(!filter.includes("status=in.")||["partial","failed","previewed"].includes(row.status)):row.batch_id===filter.split("&")[0].slice(12)&&row.status==="new");matched.forEach(row=>Object.assign(row,structuredClone(patch)));return matched;}};
  return { c,tables,apply:new Function(...Object.keys(deps),`${code};return applyMercadoPagoRelease;`)(...Object.values(deps)) };
}
test("actual apply handler records only new rows and verifies them, no writes to existing rows",async()=>{
  const h=harness(),r=review(),p=await planReleaseImport(r,h.c),old=JSON.stringify(h.c.existing[0]);
  const result=await h.apply({}, {id:"admin"},"entity",r,{confirmed:true,reviewKey:p.key});
  assert.equal(result.imported,2);assert.equal(result.journalEntriesCreated,0);assert.equal(result.reconciled,0);assert.equal(result.balancesChanged,false);
  assert.equal(JSON.stringify(h.c.existing[0]),old);assert.equal(h.tables.accounting_import_batches[0].status,"partial");
  assert.ok(h.tables.accounting_audit_events.some(row=>row.action==="mercado_pago.release_imported"));
  await assert.rejects(h.apply({}, {id:"admin"},"entity",r,{confirmed:true,reviewKey:p.key}),/revision cambio/);assert.equal(h.c.existing.length,3);
});
test("explicit approval and current preview required before any write",async()=>{
  for(const payload of [{confirmed:false},{confirmed:true,reviewKey:"stale"}]){const h=harness();await assert.rejects(h.apply({}, {id:"admin"},"entity",review(),payload));assert.equal(h.tables.accounting_import_batches.length,0);}
});
test("uncertain in-progress batch cannot be restarted",async()=>{
  const h=harness(),r=review(),p=await planReleaseImport(r,h.c);
  h.tables.accounting_import_batches.push({id:"busy",entity_id:"entity",source_type:"MERCADO_PAGO",file_hash:r.hash,import_profile:MP_RELEASE_PROFILE,status:"validated"});
  await assert.rejects(h.apply({}, {id:"admin"},"entity",r,{confirmed:true,reviewKey:p.key}),/curso o incierta/);assert.equal(h.c.existing.length,1);
});
test("concurrent context change stops before bank insertion",async()=>{
  const h=harness({changeAfterClaim:true}),r=review(),p=await planReleaseImport(r,h.c);
  await assert.rejects(h.apply({}, {id:"admin"},"entity",r,{confirmed:true,reviewKey:p.key}),/concurrentes/);assert.equal(h.c.existing.length,1);
});
test("failure after insertion never claims no writes; refresh is idempotent",async()=>{
  const h=harness({failVerify:true}),r=review(),p=await planReleaseImport(r,h.c);
  await assert.rejects(h.apply({}, {id:"admin"},"entity",r,{confirmed:true,reviewKey:p.key}),/verificar el lote/);
  assert.equal(h.c.existing.length,3);assert.equal(h.tables.accounting_import_batches[0].summary.verification_pending,true);
  assert.equal((await planReleaseImport(r,h.c)).counts.new,0);
});
test("bank insert failure leaves only an auditable partial batch",async()=>{
  const h=harness({failBeforeBank:true}),r=review(),p=await planReleaseImport(r,h.c);
  await assert.rejects(h.apply({}, {id:"admin"},"entity",r,{confirmed:true,reviewKey:p.key}));assert.equal(h.c.existing.length,1);assert.equal(h.tables.accounting_import_batches[0].status,"partial");
});
test("route retains active-session/admin checks and application cannot post or reconcile",()=>{
  const route=source.slice(source.indexOf('if ((route === "mercado-pago/reports"'),source.indexOf('if (route === "facto/foreign-documentary-review"'));
  assert.match(route,/requirePermission\(profile, "config"\)/);assert.match(route,/requirePermission\(profile, "import"\)/);
  assert.ok(source.indexOf("await authenticate(request, rest)")<source.indexOf('if ((route === "mercado-pago/reports"'));
  assert.doesNotMatch(fn.getText(tree),/postBank|postImported|confirmImport|rpc\(|deleteRows|reconciliation_status:/);
  assert.match(source,/manual_reconciliation_required === true\) continue/);
});
