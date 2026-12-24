import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import * as policy from '../supabase/functions/accounting-center/management-costs.ts';
import { creditNoteCostReview } from '../supabase/functions/accounting-center/credit-note-costs.ts';
const entity = '11111111-1111-4111-8111-111111111111', actor = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333', noteId = '44444444-4444-4444-8444-444444444444';
const invoice = { id, entity_id: entity, source_type: 'FACTO', document_type: 'sales_invoice', external_id: '900', folio: '1001',
  counterpart_tax_id: '77777777-7', counterpart_name: 'Fixture', issued_on: '2026-01-02', currency: 'CLP', exchange_rate: 1,
  net_amount: 100000, exempt_amount: 0, tax_amount: 19000, total_amount: 119000, total_clp: 119000, status: 'posted', data_quality: 'validated',
  raw_payload: { header: { taxbureau_validation_status: 3, received_issued_flag: 1,
    details: [{ line_description: 'Producto de prueba', quantity: 2, unit_price: 50000 }] } } };
const note = { ...invoice, id: noteId, folio: '86', external_id: '901', issued_on: '2026-02-03', document_type: 'sales_credit_note',
  net_amount: 20000, total_amount: 23800, total_clp: 23800, tax_amount: 3800,
  raw_payload: { header: { taxbureau_validation_status: 3, references: [{ reference_number: 1001, reference_date: '2026-01-02', reference_type: 3, document_type_taxbureau: 33, document_id: 900 }] } } };
const evidence = 'Confirmacion documentada de gestion; no representa un costo historico.';
const input = { ...policy.managementDraft(invoice), evidence };
test('a mixed estimate can leave actual freight unknown without dropping its source line', () => {
  const mixed = structuredClone(invoice);
  mixed.raw_payload.header.details = [
    { line_description: 'Rejilla', quantity: 1, unit_price: 95000 },
    { line_description: 'Gastos de envío', quantity: 1, unit_price: 5000 },
  ];
  const proposal = { ...policy.managementDraft(mixed), evidence, amountClp: 41560 };
  Object.assign(proposal.lines[0], { method: 'current_catalog', sku: 'FIXTURE', unitCostClp: 41560, costClp: 41560, marginPercent: null });
  Object.assign(proposal.lines[1], { method: 'excluded_shipping', costClp: 0, marginPercent: null });
  const saved = policy.validateManagementInput(proposal, mixed);
  assert.deepEqual(saved, proposal);
  assert.equal(saved.lines[1].netClp, 5000);
  const read = policy.managementReadModel([record(saved, mixed)], [mixed], [], accounts);
  assert.equal(policy.managementScenario(read, '2026-01-01', '2026-12-31', {grossProfit:100000,operatingProfit:80000}).amountClp,41560);
  for (const description of ['envio', 'Despacho', 'GASTOS DE ENVÍO', 'Costo de despacho']) {
    const source = structuredClone(mixed), p = structuredClone(proposal);
    source.raw_payload.header.details[1].line_description = p.lines[1].description = description;
    assert.equal(policy.validateManagementInput(p,source).amountClp,41560);
  }
  for (const change of [{costClp:1},{marginPercent:30},{sku:'X'},{unitCostClp:1},{quantity:2},{netClp:0},{description:'Producto'}]) {
    const p = structuredClone(proposal);
    Object.assign(p.lines[1],change);
    assert.throws(()=>policy.validateManagementInput(p,mixed));
  }
  for (const name of ['Rejilla','Producto con envio','Despacho de herramientas']) {
    const source = structuredClone(mixed), p = structuredClone(proposal);
    source.raw_payload.header.details[1].line_description = p.lines[1].description = name;
    assert.throws(()=>policy.validateManagementInput(p,source),/despacho/);
  }
  assert.throws(()=>policy.validateManagementInput({...proposal,scope:'goods'},mixed),/despacho/);
  assert.throws(()=>policy.validateManagementInput({...proposal,lines:proposal.lines.slice(0,1)},mixed),/todas/);
  const noCatalog = policy.managementDraft(mixed);
  noCatalog.lines[1] = proposal.lines[1];
  assert.throws(()=>policy.validateManagementInput({...noCatalog,evidence,amountClp:noCatalog.lines[0].costClp},mixed),/catalogo/);
});
const accounts = ['cost_of_sales','inventory','net_sales'].map((classification, i) => ({ id: `55555555-5555-4555-8555-55555555555${i}`, classification }));
const notes = () => creditNoteCostReview([invoice,note], [], accounts, '2026-12-04');
const prepare = (payload = input, source = invoice, revision = 0) => ({ payload, sourceSnapshot: policy.managementSourceSnapshot(source),
  relatedId: source.id === noteId ? id : null, relatedSnapshot: source.id === noteId ? policy.managementSourceSnapshot(invoice) : null, expectedRevision: revision });
const record = (payload = input, source = invoice, revision = 1) => ({ id: 'review', source_document_id: source.id, revision, created_at: '2026-12-04',
  payload, source_snapshot: policy.managementSourceSnapshot(source), related_source_id: source.id === noteId ? id : null,
  related_snapshot: source.id === noteId ? policy.managementSourceSnapshot(invoice) : null });

test('30 percent margin is 70 percent of net; VAT is never the base', () => {
  assert.equal(policy.validateManagementInput(input,invoice).amountClp,70000);
  assert.equal(input.lines[0].netClp,100000);
  const discounted = { ...invoice, net_amount: 99999, raw_payload: { header: { ...invoice.raw_payload.header, details: [
    { line_description: 'A', quantity: 1, unit_price: 50000 }, { line_description: 'B', quantity: 1, unit_price: 50000 }] } } };
  const draft = { ...policy.managementDraft(discounted), evidence };
  assert.equal(draft.lines.reduce((s,l)=>s+l.netClp,0),99999);
  assert.equal(policy.validateManagementInput(draft,discounted).amountClp,69999);
});
test('current catalog cost can exceed historical sale price without hiding the loss', () => {
  const value = structuredClone(input); Object.assign(value.lines[0], { method:'current_catalog', sku:'ITEM',unitCostClp:60000,marginPercent:null,costClp:120000 }); value.amountClp=120000;
  assert.equal(policy.validateManagementInput(value,invoice).amountClp,120000);
});
test('invalid identity, incomplete lines, currencies, amounts and formula tampering fail closed', () => {
  for (const change of [{folio:'other'},{date:'2026-01-03'},{netClp:119000},{evidence:'short'},{lines:[]},{amountClp:69999}])
    assert.throws(()=>policy.validateManagementInput({...input,...change},invoice));
  for (const change of [{currency:'USD'},{status:'voided'},{data_quality:'inconsistent'},{exchange_rate:2},
    {raw_payload:{header:{...invoice.raw_payload.header,taxbureau_validation_status:5}}}])
    assert.throws(()=>policy.validateManagementInput(input,{...invoice,...change}));
  for (const change of [{quantity:1},{description:'Different'},{netClp:119000},{marginPercent:100},{marginPercent:-1},{costClp:70001},{unitCostClp:0}])
    assert.throws(()=>policy.validateManagementInput({...input,lines:[{...input.lines[0],...change}]},invoice));
});
test('note facts never become negative or positive estimated accounting costs', () => {
  assert.equal(notes()[0].kind,'partial');
  for(const kind of ['price_only','undelivered']) {
    const p={...policy.managementDraft(note),kind,evidence};
    assert.equal(policy.validateManagementInput(p,note,notes()[0]).amountClp,null);
    assert.throws(()=>policy.validateManagementInput({...p,amountClp:100},note,notes()[0]));
    assert.throws(()=>policy.validateManagementInput(p,note,{...notes()[0],reversedCost:100}));
    const reviews=notes(), model=policy.managementReadModel([record(p,note)],[invoice,note],[],accounts);
    policy.applyManagementNoteReviews(reviews,model);
    assert.equal(reviews[0].pending,kind==='undelivered');
  }
});
test('snapshots ignore sync timestamps but invalidate changed economics and linked invoices', () => {
  assert.deepEqual(policy.managementSourceSnapshot(invoice),policy.managementSourceSnapshot({...invoice,updated_at:'later'}));
  assert.equal(policy.managementReadModel([record()],[{...invoice,net_amount:1}],[],accounts)[0].state,'stale');
  assert.equal(policy.managementReadModel([record()],[invoice,note],[],accounts)[0].state,'stale');
  const p={...policy.managementDraft(note),evidence};
  assert.equal(policy.managementReadModel([record(p,note)],[{...invoice,net_amount:1},note],[],accounts)[0].state,'stale');
});
test('any existing cost state supersedes estimates; revisions and month filters never double count', () => {
  for (const status of ['posted','draft','reversed','voided']) {
    const lines=[{account_id:accounts[0].id,accounting_journal_entries:{source_document_id:id,status}}];
    assert.equal(policy.managementReadModel([record()],[invoice],lines,accounts)[0].state,'superseded_by_cost');
  }
  const model=policy.managementReadModel([record(),record(input,invoice,2)],[invoice],[],accounts);
  assert.equal(model.length,1); assert.equal(model[0].revision,2);
  const totals={grossProfit:90000,operatingProfit:80000,salesCostMissingDocuments:3,creditNoteCostPending:2};
  assert.deepEqual(policy.managementScenario(model,'2026-01-01','2026-12-31',totals), {available:true,amountClp:70000,documents:1,grossProfitClp:20000,operatingProfitClp:10000,remainingUnestimated:2,stale:0,unresolvedNotes:2});
  assert.equal(policy.managementScenario(model,'2026-02-01','2026-02-28',totals).documents,0);
  assert.equal(policy.managementScenario([], '2026-01-01','2026-12-31',totals,false).amountClp,null);
});

test('posting a reviewed note supersedes its review without concealing economic or reference changes', () => {
  const original = { ...note, status: 'validated' };
  const p = { ...policy.managementDraft(original), kind: 'undelivered', evidence };
  const saved = record(p, original);
  const lines = [{ account_id: accounts[0].id, accounting_journal_entries: { source_document_id: noteId, status: 'posted' } }];
  const state = (source = note, costLines = lines, related = invoice) => policy.managementReadModel([saved], [related, source], costLines, accounts)[0].state;
  assert.equal(state(), 'superseded_by_cost');
  assert.equal(state(note, []), 'stale');
  for (const status of ['draft', 'validated', 'reversed', 'voided'])
    assert.equal(state(note, [{ ...lines[0], accounting_journal_entries: { source_document_id: noteId, status } }]), 'stale');
  for (const change of [{ net_amount: 1 }, { issued_on: '2026-02-04' }, { status: 'voided' },
    { raw_payload: { header: { ...note.raw_payload.header, references: [] } } }]) assert.equal(state({ ...note, ...change }), 'stale');
  assert.equal(state(note, lines, { ...invoice, status: 'validated' }), 'stale');
  const draftSaved = { ...saved, source_snapshot: { ...saved.source_snapshot, status: 'draft' } };
  assert.equal(policy.managementReadModel([draftSaved], [invoice, note], lines, accounts)[0].state, 'stale');
});

const source = await readFile(new URL('../supabase/functions/accounting-center/index.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source.slice(source.indexOf('async function reviewManagementCosts('),source.indexOf('async function createAccount(')),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
test('backend requires current preview, explicit confirmation, distinct documents, authenticated actor', async()=>{
  const writes=[]; let documents=[invoice];
  class HttpError extends Error {constructor(status,message){super(message);this.status=status;}}
  const deps={...policy,requiredUuid:x=>x,accountingToday:()=> '2026-12-04', HttpError,asObject:x=>x, creditNoteCostReview,
    readSourceDocumentSummaries:async()=>documents,selectRows:async()=>documents,
    selectAllRows:async(_,path)=>path.startsWith('accounting_accounts')?accounts:[],
    sha256Text:x=>createHash('sha256').update(x).digest('hex'),requestIdToUuid:()=>actor,
    rpc:async(...args)=>{writes.push(args);return{saved:1};}};
  const execute=new Function(...Object.keys(deps),`${compiled};return reviewManagementCosts;`)(...Object.values(deps));
  const run=p=>execute({}, {id:actor}, 'request',{entityId:entity,rows:[input],...p},false);
  const {preview}=await run({preview:true});assert.equal(writes.length,0);
  for(const patch of [{},{confirmed:true,reviewKey:'stale'},{rows:[input,input]}])await assert.rejects(()=>run(patch));
  await run({confirmed:true,reviewKey:preview.reviewKey});assert.equal(writes.length,1);assert.equal(writes[0][2].p_actor_id,actor);
  documents=[invoice,note];await assert.rejects(()=>run({preview:true}),/notas de credito/);
  const route=source.slice(source.indexOf('if (route === "management-cost-reviews"'),source.indexOf('if (route === "facto/cost-return-review"'));
  assert.match(route,/requirePermission\(profile, request.method === "GET" \? "view" : "post"\)/);
});

const migration=await readFile(new URL('../supabase/migrations/20261204180706_accounting_management_cost_reviews.sql',import.meta.url),'utf8');
const variableFix=await readFile(new URL('../supabase/migrations/20261204184620_fix_management_review_variable_names.sql',import.meta.url),'utf8');
test('real SQL migration: access control, snapshots, atomicity, revision concurrency and idempotency',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
      create table auth.users(id uuid primary key); create table profiles(id uuid primary key,active boolean,role text);
      create table accounting_entities(id uuid primary key,active boolean);
      create table accounting_source_documents(id uuid primary key,entity_id uuid,source_id text default 'provider-document',source_type text,document_type text,external_id text,folio text,
        counterpart_tax_id text,issued_on date,currency text,exchange_rate numeric,net_amount numeric,exempt_amount numeric,tax_amount numeric,total_amount numeric,total_clp numeric,status text,data_quality text,raw_payload jsonb);
      create table accounting_accounts(id uuid primary key,classification text);
      create table accounting_journal_entries(id uuid primary key,source_document_id uuid);
      create table accounting_journal_lines(id uuid primary key,entry_id uuid,account_id uuid);
      create table accounting_audit_events(entity_id uuid,actor_id uuid,action text,entity_type text,entity_id_text text,reason text,previous_value jsonb,new_value jsonb,correlation_id uuid);
      insert into auth.users values('${actor}'); insert into profiles values('${actor}',true,'administrador'); insert into accounting_entities values('${entity}',true);
      grant usage on schema public,auth to service_role; grant select,update on all tables in schema public to service_role; grant insert on accounting_audit_events to service_role;`);
    for(const s of [invoice,note]){
      const {counterpart_name,...row}=s;const keys=Object.keys(row);
      await db.query(`insert into accounting_source_documents(${keys.join(',')}) values(${keys.map((_,i)=>`$${i+1}`).join(',')})`,Object.values(row));
    }
    await db.exec(migration);
    for(const s of [invoice,note]) assert.deepEqual((await db.query('select accounting_management_source_snapshot($1) s',[s.id])).rows[0].s,policy.managementSourceSnapshot(s));
    const call=async rows=>(await db.query('select accounting_save_management_cost_reviews($1,$2::jsonb,$3,$4) result',[entity,JSON.stringify(rows),actor,actor])).rows[0].result;
    await assert.rejects(()=>call([prepare()]),/source_id.*ambiguous/);
    assert.equal((await db.query('select count(*)::int n from accounting_management_cost_reviews')).rows[0].n,0);
    await db.exec(variableFix);
    await db.exec('set role authenticated'); await assert.rejects(()=>call([prepare()]),/permission denied/); await db.exec('reset role');
    const p=prepare();const bad=prepare({...policy.managementDraft(note),evidence},note);bad.sourceSnapshot.net_amount=1;
    await assert.rejects(()=>call([p,bad]),/source_changed/);
    assert.equal((await db.query('select count(*)::int n from accounting_management_cost_reviews')).rows[0].n,0);
    await db.exec('set role service_role');
    const saved=await call([p]);assert.equal(saved.saved,1);assert.equal(saved.journalEntriesCreated,0);
    assert.deepEqual(await call([p]),saved);
    const changed=prepare({...input,evidence:evidence+' Revisado.'});await assert.rejects(()=>call([changed]),/concurrent/);
    changed.expectedRevision=1;await call([changed]);
    const np=prepare({...policy.managementDraft(note),evidence},note);await call([np]);await call([np]);
    assert.equal((await db.query('select count(*)::int n from accounting_management_cost_reviews')).rows[0].n,3);
    await assert.rejects(()=>db.exec('delete from accounting_management_cost_reviews'),/permission denied/);
    await db.exec('reset role');
    await db.exec(`update profiles set role='vendedor' where id='${actor}'`);await assert.rejects(()=>call([p]),/permission/);
    await db.exec(`update profiles set role='administrador'; insert into accounting_accounts values('${accounts[0].id}','cost_of_sales');
      insert into accounting_journal_entries values('${actor}','${id}'); insert into accounting_journal_lines values('${actor}','${actor}','${accounts[0].id}');`);
    await assert.rejects(()=>call([changed]),/cost_exists/);
    assert.equal((await db.query('select count(*)::int n from accounting_journal_entries')).rows[0].n,1);
    assert.equal((await db.query('select count(*)::int n from accounting_audit_events')).rows[0].n,3);
  }finally{await db.close();}
});
