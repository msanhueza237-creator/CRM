import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { reportedPurchaseSources } from '../supabase/functions/accounting-center/facto-reported-purchase.ts';
import { verifyGenericUnpaidSources, verifiedUnpaidFormat, assertUnpaidRowsMatch } from '../supabase/functions/accounting-center/facto-unpaid-verification.ts';
import { isPostableFactoDocument } from '../supabase/functions/accounting-center/facto-document-policy.ts';

const now = Date.parse('2026-12-10T22:00:00Z');
const payload = { document_id: '900', document_number: 1100, document_type_taxbureau: 33,
  received_issued_flag: 0, document_status: 1, taxbureau_validation_status: null,
  receiver_tax_id_code: '77111111-1', issuer_tax_id_code: '77222222-2', issuer_name: 'Proveedor de prueba',
  issue_date: '2026-12-01', net_amount: '10000.00', taxes_amount: '1900.00', total_amount: '10500.00', currency_id: 39 };
const records = ['purchase_documents', 'purchase_document_details'].map((resource, i) => ({
  id: `integration-${i}`, resource, external_id: '900', payload: {...payload}, observed_at: '2026-12-10T21:00:00Z' }));
const evidence = reportedPurchaseSources(records, '77.111.111-1', now);
assert.equal(evidence.length, 1);
assert.equal(evidence[0].tax_amount, 1900);
assert.equal(evidence[0].total_amount, 10500);
assert.equal(evidence[0].status, 'inconsistent');
assert.equal(isPostableFactoDocument(evidence[0]), false);
assert.deepEqual(reportedPurchaseSources(records, '77111111-1', now + 25*60*60*1000), []);
assert.deepEqual(reportedPurchaseSources(records, '77333333-3', now), []);
assert.deepEqual(reportedPurchaseSources(records.slice(1), '77111111-1', now), []);
assert.deepEqual(reportedPurchaseSources([...records, records[0]], '77111111-1', now), []);
for (const patch of [{currency_id: 40}, {received_issued_flag: 1}, {document_status: 0},
  {taxbureau_validation_status: 5}, {document_type_taxbureau: 61}, {total_amount: 11900},
  {total_amount: 0}, {total_amount: 'invalid'}, {issuer_name: ''}, {receiver_tax_id_code: ''}]) {
  assert.deepEqual(reportedPurchaseSources(records.map(row => ({...row, payload: {...payload, ...patch}})), '77111111-1', now), []);
}
assert.deepEqual(reportedPurchaseSources(records.map((row,i) => i ? {...row,payload:{...payload,total_amount:10600}} : row), '77111111-1', now), []);
const preview = {profile:'facto_unpaid_documents',source_type:'COLLECTIONS',summary:{},warnings:[],rows:[{
  row_number:2,fingerprint:'fingerprint',kind:'collection',errors:[],raw:{},data:{source_format:'facto_generic_documents_v1',
    document_number:'1100',document_type:'purchase_invoice',issued_on:'2026-12-01',counterpart_tax_id:'772222222',
    direction:'purchase',balance_kind:'payable',net_clp:10000,taxes_total_clp:1900,total_clp:10500,
    reported_paid_clp:500,reported_balance_clp:10000}}]};
const verified = verifyGenericUnpaidSources(preview, [], evidence);
assert.equal(verified.summary.accounting_review_documents,1);
assert.equal(verified.rows[0].data.accounting_review_required,'totals_mismatch');
assert.equal(verified.rows[0].data.verified_source_document_id,undefined);
assert.match(verified.warnings[0],/1100.*pendiente/);
const existing = {...evidence[0],id:'persisted-source'};
assert.deepEqual(verifyGenericUnpaidSources(preview,[existing],evidence),verified,'retry keeps stable evidence after source insertion');
for(const patch of [{status:'voided'},{status:'posted'},{total_clp:10501},{source_key:'other'},{currency:'USD'}, {folio:'other'}]) {
  assert.throws(()=>verifyGenericUnpaidSources(preview,[{...existing,...patch}],evidence));
}
assert.throws(()=>verifyGenericUnpaidSources(preview,[],[]));
const stored=verified.rows.map(row=>({...row,validation_errors:[],normalized_data:{kind:row.kind,...row.data}}));
assertUnpaidRowsMatch(verified,stored);
for(const patch of [{total_clp:10501},{reported_balance_clp:10001},{counterpart_tax_id:'other'}]) {
  assert.throws(()=>verifyGenericUnpaidSources({...preview,rows:[{...preview.rows[0],data:{...preview.rows[0].data,...patch}}]},[],evidence));
}

const edge = await readFile('supabase/functions/accounting-center/index.ts','utf8');
function load(context,names) {
  const tree=ts.createSourceFile('test.ts',edge,ts.ScriptTarget.Latest,true);
  const code=ts.transpileModule(tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))
    .map(node=>node.getText(tree)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  return new Function(...Object.keys(context),`${code};return {${names.join(',')}}`)(...Object.values(context));
}
const writes=[];
class HttpError extends Error { constructor(status,message) { super(message);this.status=status; } }
let concurrentTarget=null;
const context={HttpError,verifiedUnpaidFormat,numeric:x=>Number(x||0),isFactoDispatchGuide:()=>false,
  normalizeDocumentNumber:String,normalizeTaxForMatch:String,normalizeText:String,sha256Text:async()=> 'hash',
  selectRows:async()=>concurrentTarget?[concurrentTarget]:[],
  insertRows:async(_,table,rows)=> {writes.push({table,rows});return rows.map(row=>({...row,id:`saved-${table}`}));},
  upsertRowsSelected:async()=>{throw Error('Must not overwrite existing financial records');},
};
const ensure=load(context,['ensureFactoWorkbookDocument']).ensureFactoWorkbookDocument;
const data=verified.rows[0].data;
const result=await ensure({},'entity',{id:'batch',file_name:'report.xlsx'},{id:'row'},data,null,evidence[0]);
assert.equal(result.source.status,'inconsistent');
assert.equal(result.source.tax_amount,1900,'preserve the API aggregate, never derive a balancing tax');
assert.equal(result.target.original_amount_clp,10500);
assert.match(result.target.notes,/pendiente de revision/);
assert.equal(result.target.paid_amount_clp,0);
assert.deepEqual(writes.map(row=>row.table),['accounting_source_documents','accounting_payables']);
const count=writes.length;
concurrentTarget={id:'existing-ap',paid_amount_clp:700,status:'voided'};
const retry=await ensure({},'entity',{id:'batch'},{id:'row'},data,result.source,evidence[0]);
assert.equal(retry.target,concurrentTarget);
assert.equal(writes.length,count,'existing account is not reset during a concurrent/retried import');
await assert.rejects(ensure({},'entity',{id:'batch'},{id:'row'},data,null),/evidencia/);
assert.equal(writes.length,count);
console.log('Reported purchases: entity, fresh dual API evidence, identity, amounts, pending accounting, retry and non-overwriting writes passed.');
