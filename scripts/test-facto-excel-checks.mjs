import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import * as XLSX from 'xlsx';
import { bankMoney, bankIsoDate } from '../supabase/functions/accounting-center/bank-normalizers.ts';
import { verifiedCheckSupplement, buildCheckPortfolio } from '../supabase/functions/accounting-center/check-portfolio.ts';
import { verifiedUnpaidFormat, assertUnpaidRowsMatch } from '../supabase/functions/accounting-center/facto-unpaid-verification.ts';

function functions(source, context, names) {
  context = { verifiedUnpaidFormat, ...context };
  const tree = ts.createSourceFile('test.ts', source, ts.ScriptTarget.Latest, true);
  const pieces = tree.statements.filter(n => ts.isFunctionDeclaration(n) && (!names || names.includes(n.name?.text)));
  const code = ts.transpileModule(pieces.map(n => n.getText(tree).replace(/^export /, '')).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return new Function(...Object.keys(context), `${code};return {${(names || pieces.map(n => n.name.text)).join(',')}}`)(...Object.values(context));
}
const parser = functions(await readFile('supabase/functions/accounting-center/facto-excel-parsers.ts', 'utf8'), { XLSX, money: bankMoney, isoDate: bankIsoDate });
const header = ['Nombre Titular', 'Banco', 'Numero Documento', 'Numero', 'Fecha', 'Fecha Cobro', 'Monto', 'Rut Receptor', 'Activo/Inactivo'];
const first = ['Cliente de prueba', 'Santander', '1557', '000232', '14-09-2026', '30-09-2026', 60000, '771111111', 'Activo'];
const second = [...first]; second[2] = '1558'; second[6] = 40000;
function workbook(sheets, bookType = 'xlsx') {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(book, { bookType, type: 'buffer' });
}
const parse = (sheets, type) => parser.parseFactoExcelWorkbook(workbook(sheets, type), 'facto_checks_banco_estado');
const report = await parse({ Portada: [['Listado Facto']], Cheques: [header, first, header, second] });
assert.equal(report.rows.length, 2);
assert.equal(report.summary.amount_clp, 100000);
assert.equal(report.rows[0].data.check_number, '000232');
assert.equal(report.rows[0].data.source_sheet, 'Cheques');
assert.notEqual(report.rows[0].fingerprint, report.rows[1].fingerprint);
assert.deepEqual(report.rows.flatMap(r => r.errors), []);
const multi = await parse({ Uno: [header, first], Dos: [header, second] }, 'xls');
assert.equal(multi.rows.length, 2);
assert.notEqual(multi.rows[0].row_number, multi.rows[1].row_number);
assert.deepEqual(multi.rows.flatMap(r => r.errors), []);
const formatted = [...first]; formatted[6] = '$1.234.567'; formatted[4] = new Date('2026-09-14T00:00:00Z');
const localized = await parse({ Datos: [header, formatted] });
assert.equal(localized.summary.amount_clp, 1234567);
assert.equal(localized.rows[0].data.received_on, '2026-09-14');
assert.deepEqual(localized.rows[0].errors, []);
const repeated = await parse({ Uno: [header, first], Dos: [header, first] });
assert.match(repeated.rows[1].errors.join(' '), /repetida/);
for (const [index, value, expected] of [[0, '', /Titular/], [1, '', /Banco/], [4, '31-02-2026', /Fecha del cheque/], [5, 'abc', /cobro/], [6, -100, /Monto/], [6, 'abc', /Monto/], [8, '', /Estado/], [8, 'desconocido', /Estado/]]) {
  const invalid = [...first]; invalid[index] = value;
  assert.match((await parse({ Datos: [header, invalid] })).rows[0].errors.join(' '), expected);
}
await assert.rejects(parse({ Datos: [header] }), /no contiene cheques/);
await assert.rejects(parse({ Datos: [header, first], Rota: [second] }), /sin un encabezado/);
const noNumber = [...first]; noNumber[3] = ''; noNumber[6] = 'abc';
assert.match((await parse({ Datos: [header, noNumber] })).rows[0].errors.join(' '), /cheque faltante/);
assert.equal((await parse({ Datos: [header, first, ['Total', '', '', '', '', '', 60000]] })).rows.length, 1);

// Current Facto export uses Identificador instead of Rut and changes column order.
const currentHeader = ['Nombre Titular', 'Banco', 'Fecha', 'Razón Social Receptor', 'Detalle', 'Activo/Inactivo', 'Número Documento', 'Número', 'Receptor/Emisor', 'Fecha Cobro', 'Monto', 'Tipo', 'Razón Social Emisor', 'Identificador Emisor', 'Identificador Receptor'];
const currentRow = ['Cliente de prueba', 'Santander', '01-01-2027', 'Cliente de prueba Limitada', '', 'Activo', '2000', '999', 'Receptor', '', 100000, 'Factura electronica emitida', 'Empresa emisora', '77.222.222-2', '77.111.111-1'];
const current = await parser.parseFactoExcelWorkbook(workbook({ Datos: [currentHeader, currentRow] }));
assert.equal(current.profile, 'facto_checks_banco_estado');
assert.equal(current.rows[0].data.customer_tax_id, '771111111');
assert.equal(current.rows[0].data.issuer_tax_id, '772222222');
assert.equal(current.rows[0].data.received_on, '2027-01-01', 'future instrument dates are retained');
assert.equal(current.summary.active_amount_clp, 100000);
assert.deepEqual(current.rows[0].errors, []);
const inactive = [...currentRow]; inactive[5] = 'Inactivo'; inactive[7] = '998'; inactive[9] = '27-11-2026';
const missingBank = [...currentRow]; missingBank[1] = ''; missingBank[7] = '997';
const history = await parse({ Datos: [currentHeader, currentRow, missingBank, inactive] });
assert.equal(history.summary.active_rows, 2);
assert.equal(history.summary.active_amount_clp, 200000, 'reported totals include invalid rows, never silently drop them');
assert.equal(history.summary.inactive_rows, 1);
assert.equal(history.summary.inactive_amount_clp, 100000);
assert.match(history.rows[1].errors.join(' '), /Banco emisor faltante/);
assert.notEqual(history.rows[1].data.issuer_bank, 'Santander', 'never infer a missing bank from adjacent rows');
const conflicting = await parse({ Datos: [[...currentHeader, 'Rut Receptor'], [...currentRow, '773333333']] });
assert.match(conflicting.rows[0].errors.join(' '), /no coinciden/);
const outgoing = [...currentRow]; outgoing[8] = 'Emisor';
assert.match((await parse({ Datos: [currentHeader, outgoing] })).rows[0].errors.join(' '), /Receptor\/Emisor/);
const reordered = await parse({ Datos: [header, first, currentHeader, currentRow] });
assert.deepEqual(reordered.rows.flatMap(row => row.errors), []);
assert.equal(reordered.rows[1].data.check_number, '999');
await assert.rejects(parse({ Datos: [[...currentHeader, 'Banco'], [...currentRow, 'Otro banco']] }), /encabezados repetidos/);

const source = await readFile('supabase/functions/accounting-center/index.ts', 'utf8');
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const helpers = functions(source, { HttpError, asObject: x => x || {} }, [
  'physicalCheckBusinessKey', 'checkBusinessKey', 'normalizeText', 'normalizeDocumentNumber',
  'normalizeTaxForMatch', 'dateValue', 'findExistingFactoCheck', 'findFactoSourceDocument',
]);
const checks = [];
const writes = [];
let concurrentUpdate = false;
const context = {
  verifiedCheckSupplement,
  ...helpers, HttpError, asObject: x => x || {}, numeric: x => Number(x || 0),
  expectedBankAccount: async () => ({ id: 'bank' }),
  selectAllRows: async () => checks,
  patchRows: async (_, table, filter, payload) => {
    assert.equal(table, 'accounting_checks');
    const row = checks.find(check => `id=eq.${check.id}&updated_at=eq.${encodeURIComponent(check.updated_at)}` === filter);
    if (concurrentUpdate || !row) return [];
    Object.assign(row, payload); writes.push(table); return [row];
  },
  insertRows: async (_, table, payload) => {
    assert.equal(table, 'accounting_checks');
    writes.push(table); return payload.map(row => ({ id: `check-${checks.length}`, ...row }));
  },
};
const { consolidateFactoCheckRows, existingFactoExcelDuplicates } = functions(source, context, ['consolidateFactoCheckRows', 'existingFactoExcelDuplicates']);
const rows = report.rows.map((row, i) => ({ id: `row-${i}`, normalized_data: row.data }));
const apply = (data = rows, batch = 'batch1', at = '2026-09-14T12:00:00Z') => consolidateFactoCheckRows({}, 'entity', batch, data, [], [], at);
await apply();
assert.equal(checks.length, 1);
assert.equal(checks[0].amount_clp, 100000);
assert.equal(checks[0].status, 'portfolio');
assert.equal(checks[0].facto_collected_on, null);
assert.equal(checks[0].metadata.allocations.length, 2);
checks[0].receivable_id = 'existing-opening-receivable';
assert.equal((await existingFactoExcelDuplicates({}, 'entity', report)).size, 0, 'existing cheques must be updated, not skipped');
await apply(rows.map(row => ({ ...row, id: `${row.id}-retry` })));
assert.equal(checks.length, 1);
assert.equal(checks[0].amount_clp, 100000, 'retry retains the complete multi-invoice cheque');
assert.equal(checks[0].receivable_id, 'existing-opening-receivable');
const changed = rows.map(row => ({ ...row, normalized_data: { ...row.normalized_data, source_status: 'Inactivo', due_on: '2026-10-01' } }));
await apply(changed, 'batch2', '2026-09-14T13:00:00Z');
assert.equal(checks.length, 1, 'due date changes do not create a second cheque');
assert.equal(checks[0].status, 'deposited');
assert.equal(checks[0].bank_evidence_status, 'pending');
const count = writes.length;
concurrentUpdate = true;
await assert.rejects(apply(changed, 'new', '2026-09-14T14:00:00Z'), /cambió durante la importación/);
concurrentUpdate = false;
checks[0].receipts = [{ id: 'posted' }];
await assert.rejects(apply(changed.slice(0,1), 'new', '2026-09-14T14:00:00Z'), /aplicación contable/);
checks[0].receipts = [];
assert.equal(writes.length, count);
await assert.rejects(apply(), /despu/);
assert.equal(writes.length, count, 'stale workbook makes no changes');
for (const status of ['collected', 'protested', 'voided']) {
  checks[0].status = status;
  checks[0].notes = 'Estado manual confirmado';
  checks[0].settlement_bank_account_id = 'other-bank';
  await apply(changed, 'batch3', '2026-09-14T14:00:00Z');
  assert.equal(checks[0].status, status);
  assert.equal(checks[0].notes, 'Estado manual confirmado');
  assert.equal(checks[0].settlement_bank_account_id, 'other-bank');
}
checks[0].bank_evidence_status = 'matched';
const beforeConflict = writes.length;
await assert.rejects(apply(changed.slice(0, 1), 'batch4', '2026-09-14T15:00:00Z'), /monto distinto/);
assert.equal(writes.length, beforeConflict);
await apply(changed, 'batch4', '2026-09-14T15:00:00Z');
assert.equal(checks[0].status, 'collected');
checks.push({ id: 'absent', check_number: '999', bank_name: 'BancoEstado', amount_clp: 80000, status: 'portfolio' });
await apply(changed, 'batch5', '2026-09-14T16:00:00Z');
assert.equal(checks.find(row => row.id === 'absent').status, 'portfolio');
const stranger = { ...report.rows[0].data, customer_tax_id: '772222222', customer_name: 'Otro titular' };
assert.equal(helpers.findExistingFactoCheck(checks, stranger), undefined);
const withoutTax = { ...report.rows[0].data, customer_tax_id: '', issuer_tax_id: 'issuer-company' };
assert.notEqual(helpers.physicalCheckBusinessKey(withoutTax), helpers.physicalCheckBusinessKey({ ...withoutTax, customer_name: 'Otro titular' }), 'issuer company does not identify the cheque holder');
assert.throws(() => helpers.findExistingFactoCheck([checks[0], { ...checks[0], id: 'ambiguous' }], changed[0].normalized_data), /misma identidad/);
const contradictory = rows.map((row, i) => ({ ...row, normalized_data: { ...row.normalized_data, check_number: 'new', due_on: i ? '2026-10-01' : '2026-09-30' } }));
await assert.rejects(apply(contradictory), /contradictorias/);

// Neither manual nor automatic reconciliation can charge the same invoice twice.
const { confirmReconciliation, reviewFactoCheck } = functions(source, {
  ...context, requiredUuid: x => x, requiredDate: x => x, positiveNumber: Number,
  selectRows: async (_, query) => {
    if (query.startsWith('accounting_bank_transactions?')) return [{ id:'tx', entity_id:'e', amount_clp:5000,
      bank_account_id:'bank', reconciliation_status:'unmatched', description:'DEPÓSITO CON DOCUMENTOS' }];
    if (query.startsWith('accounting_reconciliations?')) return [];
    if (query.startsWith('accounting_receivables?')) return [{ id:'ar', source_document_id:'sale', balance_clp:5000 }];
    assert.fail(query);
  },
  selectAllRows: async () => [{metadata:{allocations:[{source_document_id:'sale'}]}}],
  readReceivablesControl: async () => ({compared:{batchId:'sales'}}),
  rpc: async (_, name, params) => {
    assert.equal(name,'accounting_review_facto_check');
    assert.equal(params.p_actor,'admin');
    assert.equal(params.p_sales,'sales');
    assert.equal(params.p_key,null);
    assert.equal(params.p_amount,undefined);
    return {applied:false,reviewKey:'a'.repeat(64)};
  },
}, ['confirmReconciliation','reviewFactoCheck']);
for (const automation of ['manual','exact']) {
  await assert.rejects(confirmReconciliation({}, {}, {transactionId:'tx',automation,
    links:[{targetId:'ar',targetType:'receivable',amount:5000}]}), /segundo abono/);
}
const request = {entityId:'e',actor:'other',checkId:'check',batchId:'batch',kind:'receipt',amount:7,
  receivedOn:'2026-02-10',evidence:'Recibo de prueba',preview:true};
assert.equal((await reviewFactoCheck({}, {id:'admin'}, request)).applied, false);
await assert.rejects(reviewFactoCheck({}, {}, {...request,confirmed:true}), /Revisa el cheque/);
await assert.rejects(reviewFactoCheck({}, {}, {...request,transactionId:'tx'}), /Revisa el cheque/);
await assert.rejects(reviewFactoCheck({}, {}, {...request,preview:undefined,confirmed:true}), /Revisa el cheque/);

// Confirm blocks bad/incomplete batches before reaching consolidation; retries load all rows.
let batch = { id: 'batch', entity_id: 'entity', source_type: 'CHECKS', status: 'previewed', error_count: 1, row_count: 2 };
const confirmContext = { ...context, requiredUuid: x => x, selectRows: async () => [batch],
  selectAllRows: async (_, query) => { assert.match(query, /status=in\.\(new,imported,duplicate\)/); return rows.slice(0, 1); },
};
const { confirmFactoExcel } = functions(source, confirmContext, ['confirmFactoExcel']);
await assert.rejects(confirmFactoExcel({}, {}, 'request', { batchId: 'batch' }), /contiene errores/);
batch.error_count = 0;
await assert.rejects(confirmFactoExcel({}, {}, 'request', { batchId: 'batch' }), /todas las filas/);
assert.ok(writes.every(table => table === 'accounting_checks'), 'no bank movements, payments or journals are created');
let saved = { id: 'saved', status: 'previewed', row_count: 2, new_count: 2, duplicate_count: 0, error_count: 0, summary: { checks_total: 1 } };
const previewContext = { ...context, requiredUuid: x => x, requiredText: x => x,
  accountingToday: () => '2026-09-14',
  factoCheckStatusSummary: parser.factoCheckStatusSummary,
  downloadStorage: async () => new Uint8Array(), sha256Bytes: async () => 'hash',
  parseFactoExcelWorkbook: async () => report, selectRows: async () => [saved], selectAllRows: async () => rows,
};
const { previewFactoExcel } = functions(source, previewContext, ['previewFactoExcel']);
const resumed = await previewFactoExcel({}, {}, { entityId: 'entity', storagePath: 'test', fileName: 'test.xlsx', profile: report.profile });
assert.equal(resumed.batch.id, 'saved', 'canceled previews can be reopened without duplicate batches');
assert.equal(resumed.rows.length, 2);
saved.status = 'imported';
await assert.rejects(previewFactoExcel({}, {}, { entityId: 'entity', storagePath: 'test', fileName: 'test.xlsx', profile: report.profile }), /ya fue cargado/);
const confirmWrites = [];
batch = { ...batch, status: 'previewed', created_at: '2026-09-14T17:00:00Z', summary: {}, error_count: 0 };
const completeContext = { ...confirmContext, requestIdToUuid: x => x, consolidateFactoCheckRows,
  revalidateFactoCheckBatch: async () => {},
  readSourceDocumentSummaries: async () => [],
  selectAllRows: async (_, query) => {
    if (query.startsWith('accounting_import_rows?')) { assert.match(query, /status=in\.\(new,imported,duplicate\)/); return changed; }
    if (/^accounting_(source_documents|receivables|payables)\?/.test(query)) return [];
    throw Error(query);
  },
  patchRows: async (_, table, filter, values) => { confirmWrites.push(table); if (table === 'accounting_import_batches') Object.assign(batch, values); return []; },
  insertRows: async (_, table) => { confirmWrites.push(table); return []; },
  rpc: async (_, name) => { assert.equal(name, 'accounting_refresh_controls'); return {}; },
};
const completeHandler = functions(source, completeContext, ['confirmFactoExcel']);
const validatedSources = rows.map((row,i) => ({id:`invoice-${i}`,source_type:'FACTO',folio:row.normalized_data.source_document_number,
  document_type:'sales_invoice',counterpart_tax_id:row.normalized_data.customer_tax_id}));
{
  const saved = structuredClone(checks);
  const open = rows.map((r, i) => ({ id: 'ar-' + i, source_document_id: validatedSources[i].id }));
  const active = rows.map(r => ({ ...r, normalized_data: { ...r.normalized_data, kind: 'check', due_on: '' } }));
  const update = data => consolidateFactoCheckRows({}, 'entity', 'split', data, validatedSources, open, '2026-10-01T12:00:00Z');
  checks.length = 0;
  await update(active);
  const check = checks[0], meta = check.metadata;
  meta.allocations[1].origin = 'authorized_split';
  meta.verified_split = { check_id: check.id, number: check.check_number, origin: 'authorized_split', review: 'accepted',
    facto_amount: 60000, added_amount: 40000, confirmed_amount: 100000, base_receivable: open[0].id, added_receivable: open[1].id };
  check.receipts = meta.allocations.map(a => ({ receivable_id: a.receivable_id, amount_clp: a.amount_clp, status: 'confirmed', entry: { status: 'posted' } }));
  const reported = [active[0]];
  await update(reported);
  await update(reported);
  assert.equal(check.amount_clp, 100000);
  assert.equal(check.metadata.allocations.length, 2);
  assert.equal(checks.length, 1);
  const snapshot = () => buildCheckPortfolio({ id: 'split', status: 'imported', error_count: 0, row_count: 1 },
    [{ ...reported[0], status: 'imported' }], checks);
  assert.equal(snapshot().amountClp, 100000);
  const before = writes.length;
  await assert.rejects(update(active), /requiere revisión/);
  await assert.rejects(update([{ ...active[0], normalized_data: { ...active[0].normalized_data, amount_clp: 59999 } }]), /requiere revisión/);
  check.receipts[1].entry.status = 'reversed';
  await assert.rejects(update(reported), /requiere revisión/);
  check.metadata.verified_split.added_amount++;
  assert.equal(snapshot().verified, false);
  assert.equal(writes.length, before);
  checks.splice(0, checks.length, ...saved);
}
const linkedWithoutDebt = await consolidateFactoCheckRows({},'entity','batch5',changed,validatedSources,[],'2026-09-14T16:00:00Z');
assert.equal(linkedWithoutDebt.linkedAllocations,2);
assert.equal(linkedWithoutDebt.unmatchedAllocations,0);
assert.equal(linkedWithoutDebt.receivableLinksPending,2);
assert.equal(checks[0].metadata.allocations[0].source_document_id,'invoice-0');
const originalBytes=workbook({ Portada: [['Listado Facto']], Cheques: [header, first, header, second] });
const revalidationContext={HttpError,assertUnpaidRowsMatch,requiredText:x=>x,downloadStorage:async()=>originalBytes,
  sha256Bytes:async()=> 'original-hash',parseFactoExcelWorkbook:parser.parseFactoExcelWorkbook};
const revalidate=functions(source,revalidationContext,['revalidateFactoCheckBatch']).revalidateFactoCheckBatch;
const originalRows=report.rows.map(row=>({...row,normalized_data:{kind:row.kind,...row.data},validation_errors:[]}));
await revalidate({}, {file_hash:'original-hash',storage_path:'original',import_profile:report.profile},originalRows);
await assert.rejects(revalidate({}, {file_hash:'changed',storage_path:'original',import_profile:report.profile},originalRows),/original/);
const tampered=structuredClone(originalRows);tampered[0].normalized_data.received_on='2026-01-01';
await assert.rejects(revalidate({}, {file_hash:'original-hash',storage_path:'original',import_profile:report.profile},tampered),/difiere/);
for (let attempt = 0; attempt < 2; attempt += 1) {
  const result = await completeHandler.confirmFactoExcel({}, { id: 'user' }, 'request', { batchId: 'batch' });
  assert.equal(result.imported, 1);
  assert.equal(checks[0].amount_clp, 100000);
}
assert.ok(confirmWrites.every(table => ['accounting_import_batches', 'accounting_import_rows', 'accounting_audit_events'].includes(table)));
console.log('Cheques Facto: XLS/XLSX, hojas, validacion, actualizaciones, reintentos, titulares, conflictos y estados protegidos OK.');
