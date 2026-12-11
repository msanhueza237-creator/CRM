import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import * as XLSX from 'xlsx';
import { bankMoney, bankIsoDate } from '../supabase/functions/accounting-center/bank-normalizers.ts';
import { verifyGenericUnpaidSources, assertUnpaidRowsMatch, verifiedUnpaidFormat } from '../supabase/functions/accounting-center/facto-unpaid-verification.ts';

function load(source, context, names) {
  const tree = ts.createSourceFile('test.ts', source, ts.ScriptTarget.Latest, true);
  const functions = tree.statements.filter(node => ts.isFunctionDeclaration(node) && (!names || names.includes(node.name?.text)));
  const code = ts.transpileModule(functions.map(node => node.getText(tree).replace(/^export /, '')).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return new Function(...Object.keys(context), `${code};return {${(names || functions.map(node => node.name.text)).join(',')}}`)(...Object.values(context));
}
const parser = load(await readFile('supabase/functions/accounting-center/facto-excel-parsers.ts', 'utf8'), { XLSX, money: bankMoney, isoDate: bankIsoDate });
const headers = ['Documento', 'Fecha Doc.', 'Folio Documento', 'Razon Social', 'Rut', 'Total Neto', 'Total Impuestos', 'Total Documento', 'Pagado', 'Impago'];
const book = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([headers,
  ['Factura electronica emitida', '04-12-2026', '100', 'Cliente Prueba', '771111111', 100000, 19000, 119000, 19000, 100000],
  ['Factura electronica recibida', '03-12-2026', '101', 'Proveedor Prueba', '772222222', 100.5, 19.095, 119.595, 10, 109.595],
  ['Nota de credito electronica emitida', '04-12-2026', '1', 'Cliente Prueba', '771111111', 1000, 190, 1190, 0, 1190],
]));
const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
const preview = await parser.parseFactoExcelWorkbook(bytes, 'facto_unpaid_documents');
const sources = preview.rows.map((row, index) => ({ id: `source${index}`, source_type: 'FACTO', folio: row.data.document_number,
  document_type: row.data.document_type, issued_on: row.data.issued_on, counterpart_tax_id: row.data.counterpart_tax_id,
  currency: 'CLP', exchange_rate: 1, net_amount: row.data.net_clp, exempt_amount: 0, tax_amount: row.data.taxes_total_clp,
  total_amount: row.data.total_clp, total_clp: row.data.total_clp, data_quality: 'validated', status: 'validated' }));
const verified = verifyGenericUnpaidSources(preview, sources);
assert.equal(preview.summary.preview_only, true, 'the parser still defaults to read-only');
assert.equal(verified.summary.preview_only, false);
assert.equal(verified.summary.receivables_total_clp, 100000);
assert.equal(verified.summary.payables_total_clp, 109.595);
assert.equal(verified.summary.adjustment_documents, 1);
assert.equal(verified.rows[1].data.tax_clp, null, 'do not invent tax breakdown');
assert.equal(verified.rows[2].data.balance_kind, 'adjustment');
for (const patch of [{currency: 'USD'}, {exchange_rate: null}, {data_quality: 'inconsistent'}, {status: 'voided'},
  {total_clp: 119001}, {net_amount: 99999}, {tax_amount: 19001}, {issued_on: '2025-12-04'}, {counterpart_tax_id: ''}, {document_type: 'purchase_invoice'}]) {
  assert.throws(() => verifyGenericUnpaidSources(preview, [{...sources[0], ...patch}, ...sources.slice(1)]));
}
assert.throws(() => verifyGenericUnpaidSources(preview, [...sources, {...sources[0], id: 'ambiguous'}]), /unica/);
assert.throws(() => verifyGenericUnpaidSources({...preview, rows: [...preview.rows, preview.rows[0]]}, sources), /repetido/);
assert.throws(() => verifyGenericUnpaidSources({...preview, rows: preview.rows.map((row, i) => i ? row : {...row, errors: ['bad']})}, sources));
for (const patch of [{reported_paid_clp: 0}, {reported_balance_clp: 0}, {balance_kind: 'payable'}]) {
  assert.throws(() => verifyGenericUnpaidSources({...preview, rows: preview.rows.map((row, i) => i ? row : {...row, data: {...row.data, ...patch}})}, sources));
}
const storedRows = candidate => candidate.rows.map(row => ({id: `row${row.row_number}`, row_number: row.row_number,
  fingerprint: row.fingerprint, validation_errors: row.errors, status: 'new', normalized_data: {kind: row.kind, ...row.data}}));
assertUnpaidRowsMatch(verified, storedRows(verified));
assertUnpaidRowsMatch(verified, storedRows(preview), true);
assert.throws(() => assertUnpaidRowsMatch(verified, storedRows(preview)));
assert.throws(() => assertUnpaidRowsMatch(verified, storedRows(verified).slice(1)));
const altered = storedRows(verified); altered[0].normalized_data.reported_balance_clp++;
assert.throws(() => assertUnpaidRowsMatch(verified, altered), /difieren/);

const edge = await readFile('supabase/functions/accounting-center/index.ts', 'utf8');
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const batch = { id: 'batch', entity_id: 'entity', file_hash: 'hash', storage_path: 'original.xlsx', source_type: 'COLLECTIONS',
  import_profile: preview.profile, status: 'previewed', row_count: 3, error_count: 0,
  summary: {...verified.summary, portfolio_complete: true, coverage_from: '2026-01-01', coverage_to: '2026-12-04', evidence_sha256: 'hash'} };
const context = { HttpError, verifiedUnpaidFormat, verifyGenericUnpaidSources, assertUnpaidRowsMatch,
  readReportedPurchaseSources: async () => [],
  asObject: x => x || {}, requiredDate: x => x, requiredText: x => x, requiredUuid: x => x, numeric: x => Number(x || 0),
  accountingToday: () => '2026-12-04', downloadStorage: async () => bytes, sha256Bytes: async () => 'hash',
  parseFactoExcelWorkbook: parser.parseFactoExcelWorkbook };
const revalidate = load(edge, context, ['revalidateVerifiedUnpaidBatch']).revalidateVerifiedUnpaidBatch;
await revalidate({}, batch, storedRows(verified), sources);
await assert.rejects(revalidate({}, batch, altered, sources), /difieren/);
await assert.rejects(revalidate({}, {...batch, file_hash: 'different'}, storedRows(verified), sources));
await assert.rejects(revalidate({}, {...batch, summary: {...batch.summary, payables_total_clp: 110}}, storedRows(verified), sources));
await assert.rejects(revalidate({}, batch, storedRows(verified), [{...sources[0], status:'voided'}, ...sources.slice(1)]));

// Revalidate the existing read-only batch without duplicate batches, files, or financial writes.
const saved = {...batch, summary: preview.summary};
const rows = storedRows(preview);
const patches = [];
const upgrade = load(edge, {...context,
  isFactoDispatchGuide: parser.isFactoDispatchGuide,
  readSourceDocumentSummaries: async () => sources,
  selectRows: async () => [saved], selectAllRows: async () => rows,
  getFactoExcelPreview: async () => ({batch:saved, rows}),
  patchRows: async (_, table, filter, values) => {
    patches.push(table);
    if (table === 'accounting_import_batches') Object.assign(saved, values);
    else {
      assert.equal(saved.summary.preview_only, true);
      const rowNumber = Number(filter.match(/row_number=eq\.(\d+)/)[1]);
      Object.assign(rows.find(row => row.row_number === rowNumber), values);
    }
    return [];
  },
}, ['previewFactoExcel', 'factoOpenBalanceKind']);
await upgrade.previewFactoExcel({}, {id:'admin'}, {entityId:'entity', storagePath:'original.xlsx', fileName:'original.xlsx',
  profile: preview.profile, completeReport:true, fromDate:'2026-01-01', toDate:'2026-12-04'});
assert.equal(saved.summary.preview_only, false);
assert.equal(saved.summary.source_format, verifiedUnpaidFormat);
assert.equal(saved.summary.source_verified_by, 'admin');
assertUnpaidRowsMatch(verified, rows);
assert.ok(patches.every(table => ['accounting_import_batches', 'accounting_import_rows'].includes(table)));
const count = patches.length;
await upgrade.previewFactoExcel({}, {id:'admin'}, {entityId:'entity', storagePath:'original.xlsx', fileName:'original.xlsx',
  profile: preview.profile, completeReport:true, fromDate:'2026-01-01', toDate:'2026-12-04'});
assert.equal(patches.length, count, 'already verified previews are not overwritten');

const ar = [{id:'ar', source_document_id:'source0', paid_amount_clp:0, balance_clp:119000},
  {id:'nc', source_document_id:'source2', status:'pending'}, {id:'protected', source_document_id:'voided', status:'voided'}];
const ap = [{id:'ap', source_document_id:'source1', paid_amount_clp:42, balance_clp:77.595}];
const financialWrites = [];
const confirmContext = {...context, isFactoDispatchGuide:parser.isFactoDispatchGuide,
  selectRows:async () => [saved], readSourceDocumentSummaries:async () => sources,
  revalidateVerifiedUnpaidBatch:revalidate, requestIdToUuid:x=>x,
  selectAllRows:async (_, query) => {
    if (query.startsWith('accounting_import_batches')) return [];
    if (query.startsWith('accounting_import_rows')) return rows;
    if (query.startsWith('accounting_receivables')) return query.includes('id=in.') ? [ar[0]] : ar;
    if (query.startsWith('accounting_payables')) return ap;
    throw Error(query);
  },
  patchRows:async (_,table,filter,values) => {
    financialWrites.push(table);
    const target=(table==='accounting_receivables'?ar:table==='accounting_payables'?ap:[]).find(row=>`id=eq.${row.id}`===filter);
    if(target) Object.assign(target,values);
    return [];
  },
  insertRows:async (_,table) => {financialWrites.push(table); return [];},
  rpc:async (_,name,payload) => {
    if(name==='accounting_refresh_controls') return {};
    assert.equal(name,'accounting_apply_facto_outstanding_snapshot');
    assert.deepEqual(payload.p_receivable_ids,['ar','nc','protected']);
    assert.deepEqual(payload.p_payable_ids,['ap']);
    return {};
  },
  publishFactoExcelReceivablesSnapshot:async () => ({published:true}),
};
const confirm = load(edge, confirmContext, ['confirmFactoExcel','factoOpenBalanceKind','assertFactoPortfolioIsCurrent',
  'findFactoSourceDocument','normalizeDocumentNumber','normalizeTaxForMatch','normalizeText']).confirmFactoExcel;
saved.created_at='2026-12-04T10:00:00Z';
const imported=await confirm({}, {id:'admin'}, 'request', {batchId:'batch'});
assert.equal(imported.summary.adjustment_documents,1);
assert.equal(imported.summary.linked,2);
assert.equal(ar[0].reported_balance_clp,100000);
assert.equal(ap[0].reported_balance_clp,109.595);
assert.equal(ap[0].paid_amount_clp,42);
assert.equal(ap[0].balance_clp,77.595);
assert.equal(ar[1].status,'pending');
assert.ok(!financialWrites.some(table=>/journal|bank|payment/.test(table)));
const beforeWrites=financialWrites.length;
sources[0].status='voided';
await assert.rejects(confirm({}, {id:'admin'}, 'request', {batchId:'batch'}), /original requiere/);
assert.equal(financialWrites.length,beforeWrites, 'changed source blocks before any financial write');
sources[0].status='validated';
if (process.argv[2]) {
  const evidence = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const localPreview = {profile: 'facto_unpaid_documents', source_type:'COLLECTIONS', summary: evidence.batch.summary,
    warnings: [], rows: evidence.rows.map(row => {const data={...row.normalized_data};delete data.kind;return {
      row_number:row.row_number, fingerprint:row.fingerprint, errors:row.validation_errors, data, raw:{}
    };})};
  const local = verifyGenericUnpaidSources(localPreview, evidence.sources);
  assert.equal(local.rows.length, 29);
  console.log('Private evidence: 29 rows match original source identities and amounts. No writes.');
}
console.log('Verified unpaid import: fail-closed identity, currency, totals, NC, original file, retry, and read-only upgrade passed.');
