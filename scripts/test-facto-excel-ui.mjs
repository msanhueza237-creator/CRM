import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import { reportPeriod } from "../src/modules/accounting/reportNavigation.ts";
import { reportedChecks, checkInstrumentDate, checkInvoiceNumbers, checkPostingState } from "../src/modules/accounting/checkPortfolio.ts";
import { factoFreshnessLabel } from "../src/modules/accounting/factoFreshnessLabel.ts";

const source = await readFile("src/modules/accounting/AccountingCenterPage.tsx", "utf8");
const tree = ts.createSourceFile("page.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ["FactoView", "ReceivablesView", "PayablesView", "ChecksView", "FactoExcelPreviewDialog", "documentTypeLabel", "factoPreviewColumns", "AccountingImportStatus", "factoImportState"];
const pieces = tree.statements.filter((node) => names.includes(node.name?.text)
  || (ts.isVariableStatement(node) && node.declarationList.declarations.some((d) => d.name.getText(tree) === "factoExcelProfiles")));
const controls = ["CheckPosting", "GroupedCheckDeposit"];
const buttons = [];
for (const name of controls) {
  const content = await readFile("src/modules/accounting/" + name + ".tsx", "utf8");
  const file = ts.createSourceFile(name + ".tsx", content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const component = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  buttons.push(component.getText(file).replace(/^export /, ""));
}
const code = ts.transpileModule([...pieces.map((node) => node.getText(tree)), ...buttons].join("\n"), {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
const label = (value) => value || "Sin fecha";
let params = new URLSearchParams();
const context = {
  checkPostingState, ClipboardCheck: icons.ClipboardCheck, ListChecks: icons.ListChecks,
  ReceivablesReview: () => React.createElement("aside", null, "Control de cobranza"),
  React, ...Object.fromEntries(["Upload", "Search", "FileSpreadsheet", "Download", "AlertTriangle", "ShieldCheck", "X", "ScanSearch", "RefreshCw", "Plus", "FileCheck2", "ArrowRight"].map((name) => [name, icons[name]])), useState: React.useState, useEffect: React.useEffect,
  today: () => "2026-09-09", normalize: (text) => String(text).toLowerCase(),
  useSearchParams: () => [params], reportPeriod, reportedChecks, checkInstrumentDate, checkInvoiceNumbers,
  factoFreshnessLabel,
  number: (value) => Number(value || 0), clp: (value) => `$${Number(value).toLocaleString("es-CL")}`,
  date: label, shortDate: label, dateTime: label, factoProfileLabel: label, humanize: label,
  Empty: ({ text }) => React.createElement("p", null, text),
  ForeignDocumentaryReview: () => null,
  Status: ({ value }) => React.createElement("span", null, value),
  SearchField: () => React.createElement("input", { placeholder: "Cliente, RUT o documento" }),
  Table: ({ children }) => React.createElement("table", null, React.createElement("tbody", null, children)),
  factoPreviewColumns: () => ({ headers: [], values: () => [] }),
};
const components = new Function(...Object.keys(context), `${code};return {${[...names,...controls].join(",")}};`)(...Object.values(context));
const balanceColumns = components.factoPreviewColumns('facto_unpaid_documents');
assert.equal(balanceColumns.values({ balance_kind: 'informational', document_type_label: 'Guia de despacho electronica recibida' })[0], 'Informativo · sin deuda');
assert.equal(balanceColumns.values({ balance_kind: 'payable' })[0], 'Por pagar');
assert.equal(balanceColumns.values({ balance_kind: 'receivable' })[0], 'Por cobrar');
const data = { sources: [], batches: [], entity: { id: "test" }, receivables: [], payables: [], checks: [], bankAccounts: [], summary: { as_of: "2026-09-09" } };
const props = { data, busy: "", runAction: async () => true };
const upload = renderToStaticMarkup(React.createElement(components.FactoView, { ...props, excelOnly: true }));
assert.match(upload, /Cargar Excel de Facto/);
assert.match(upload, /Emisión desde/);
assert.match(upload, /Emisión hasta/);
assert.match(upload, /todos los documentos impagos/);
assert.match(upload, /Archivos complementarios/);
assert.doesNotMatch(upload, /Preparar previsualización|Actualizar ahora|Documentos financieros/);
assert.match(upload, /disabled=""[^>]*>.*Previsualizar y validar/s);
const receivables = renderToStaticMarkup(React.createElement(components.ReceivablesView, props));
assert.match(receivables, /Control de cobranza/);
assert.match(receivables, /Actualizar cartera desde Excel Facto/);
assert.match(receivables, /aria-controls="receivables-excel"/);
const payables = renderToStaticMarkup(React.createElement(components.PayablesView, props));
assert.match(payables, /Actualizar por cobrar y por pagar desde Excel Facto/);
assert.match(payables, /aria-controls="payables-excel"/);
assert.match(payables, /Sin respaldo Excel de proveedores confirmado/);
const preview = { profile: "facto_unpaid_documents", batch: { id: "test", file_name: "test.xlsx" }, warnings: [], rows: [
  { row_number: 2, fingerprint: 'a', data: { document_number: '2000' }, errors: [] },
  { row_number: 3, fingerprint: 'b', data: { document_number: '2001' }, errors: ['Monto faltante.'] },
], summary: { total: 2, new: 1, duplicates: 0, errors: 1, receivables_total_clp: 150000, payables_total_clp: 30000 } };
const review = renderToStaticMarkup(React.createElement(components.FactoExcelPreviewDialog, { preview, busy: "", close() {}, runAction: props.runAction }));
assert.match(review, /\$150.000/);
assert.match(review, /\$30.000/);
assert.match(review, /disabled=""[^>]*>Confirmar 1 registros/);
const checks = renderToStaticMarkup(React.createElement(components.ChecksView, props));
assert.match(checks, /Actualizar cheques desde Excel Facto/);
assert.match(checks, /aria-controls="checks-excel"/);
assert.match(checks, /Registrar cheque/);
const historicalButton = (role, permissions) => renderToStaticMarkup(React.createElement(components.CheckPosting, {
  ...props, data: { ...data, profile: { role, permissions }, checkPortfolio: { verified: true, batchId: "current" },
    bankAccounts: [{id: "old", active: false, account_number_masked: "Pendiente cartola Facto"}] },
  check: { status: "deposited", source_status: "Inactivo", amount_clp: 100, receivable_id: "invoice",
    settlement_bank_account_id: "old", import_batch_id: "prior", bank_evidence_status: "pending",
    metadata: { allocations: [{ receivable_id: "invoice" }] },
    receipts: [{amount_clp: 100, status: "confirmed", allocated_on: "2026-02-10", entry: {status: "posted", entry_number: 1}}] }
}));
assert.match(historicalButton("administrador", ["post", "reconcile"]), /Revisar abono histórico/);
assert.doesNotMatch(historicalButton("vendedor", ["post", "reconcile"]), /Revisar abono histórico/);
assert.doesNotMatch(historicalButton("administrador", ["post"]), /Revisar abono histórico/);
const checksData = { ...data, batches: [
  { id: 'checks', source_type: 'CHECKS', import_profile: 'facto_checks_banco_estado', file_name: 'cheques.xlsx', status: 'imported', new_count: 3, duplicate_count: 0, error_count: 0 },
  { id: 'unpaid', source_type: 'COLLECTIONS', import_profile: 'facto_unpaid_documents', file_name: 'impagos.xlsx', status: 'imported' },
] };
const checkUpload = renderToStaticMarkup(React.createElement(components.FactoView, { ...props, data: checksData, excelOnly: true, excelProfile: 'facto_checks_banco_estado' }));
assert.match(checkUpload, /Cargar listado de cheques Facto/);
assert.match(checkUpload, /Historial de cheques/);
assert.match(checkUpload, /cheques.xlsx/);
assert.doesNotMatch(checkUpload, /impagos.xlsx|Emisión desde|Contenido del archivo|todos los documentos impagos/);
const checksPreview = { ...preview, profile: 'facto_checks_banco_estado', summary: { ...preview.summary, checks_new: 1, checks_update: 2, checks_total: 3, amount_clp: 120000 } };
const checksReview = renderToStaticMarkup(React.createElement(components.FactoExcelPreviewDialog, { preview: checksPreview, busy: '', close() {}, runAction: props.runAction }));
assert.match(checksReview, /Cheques nuevos/);
assert.match(checksReview, /Cheques a actualizar/);
assert.match(checksReview, /\$120.000/);
assert.match(checksReview, /disabled=""[^>]*>Confirmar y actualizar cheques/);
const checksValid = renderToStaticMarkup(React.createElement(components.FactoExcelPreviewDialog, { preview: { ...checksPreview, rows: checksPreview.rows.map(row => ({ ...row, errors: [] })), summary: { ...checksPreview.summary, errors: 0 } }, busy: '', close() {}, runAction: props.runAction }));
assert.doesNotMatch(checksValid, /disabled=""/);
const genericBatch = { id: 'generic', file_name: 'documentos.xlsx', source_type: 'COLLECTIONS', status: 'previewed', error_count: 0, created_at: '2026-11-27T13:00:00Z', summary: { preview_only: true } };
const genericStatus = renderToStaticMarkup(React.createElement(components.AccountingImportStatus, { ...props, activeView: 'receivables', data: { ...data, profile: { permissions: ['import'] }, batches: [genericBatch] } }));
assert.match(genericStatus, /Solo previsualización/);
assert.match(genericStatus, /Revisar respaldo/);
assert.doesNotMatch(genericStatus, /Pendiente de aplicar|Revisar y aplicar/);
const retryStatus = renderToStaticMarkup(React.createElement(components.AccountingImportStatus, { ...props, activeView: 'checks',
  data: { ...data, profile: { permissions: ['import'] }, batches: [{...genericBatch,source_type:'CHECKS',status:'partial',summary:{confirmed_at:'2026-12-10'}}] } }));
assert.match(retryStatus, /<button[^>]*>.*Revisar<\/button>/);
const observedReview = renderToStaticMarkup(React.createElement(components.FactoExcelPreviewDialog, {
  preview: {...preview,rows:[{...preview.rows[0],data:{...preview.rows[0].data,accounting_review_required:'totals_mismatch'}}],
    summary:{...preview.summary,total:1,errors:0}},busy:'',close(){},runAction:props.runAction }));
assert.match(observedReview,/Saldo verificado; revisar desglose/);
assert.equal(components.factoImportState({ ...genericBatch, error_count: 1 }).action, 'Revisar errores');
const genericReview = renderToStaticMarkup(React.createElement(components.FactoExcelPreviewDialog, { preview: { ...preview, batch: genericBatch, summary: { ...preview.summary, preview_only: true, receivables_complete: false } }, busy: '', close() {}, runAction: props.runAction }));
assert.match(genericReview, /\$150.000/);
assert.match(genericReview, /solo informado/);
assert.doesNotMatch(genericReview, />Confirmar/);
params = new URLSearchParams({ from: "2026-06-01", to: "2026-06-30", search: "ADS", type: "exempt" });
const sourcesData = { ...data, profile: { role: 'administrador', permissions: [] }, factoFreshness: {}, factoSyncRuns: [], factoReceivableSyncRuns: [], paymentEvents: [], sources: [
  { id: "ads", source_type: "FACTO", document_type: "purchase_exempt_invoice", folio: "1702", issued_on: "2026-06-03", counterpart_name: "ADS CARGO", total_clp: 3128000, currency: "CLP", status: "validated", data_quality: "validated", journal_entry_id: "posted" },
  { id: "other", source_type: "FACTO", document_type: "purchase_invoice", folio: "770", issued_on: "2026-06-03", counterpart_name: "ADS CARGO", total_clp: 101150, currency: "CLP", status: "validated", data_quality: "validated" },
  { id: "old", source_type: "FACTO", document_type: "purchase_exempt_invoice", folio: "1214", issued_on: "2026-01-20", counterpart_name: "ADS CARGO", total_clp: 1860000, currency: "CLP", status: "validated", data_quality: "validated" },
] };
const filtered = renderToStaticMarkup(React.createElement(components.FactoView, { ...props, data: sourcesData }));
assert.match(filtered, /Factura de compra exenta 1702/);
assert.match(filtered, /Contabilizado/);
assert.doesNotMatch(filtered, /Factura de compra 770|Factura de compra exenta 1214/);
assert.match(filtered, /1 de 3/);
await mkdir("tmp", { recursive: true });
await writeFile("tmp/facto-excel-ui.html", `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Prueba de carga Facto</title><link rel="stylesheet" href="/src/styles.css"><link rel="stylesheet" href="/src/modules/accounting/accountingCenter.css"><body><main class="accounting-center-page" style="padding:16px;max-width:1200px;margin:auto">${upload}</main></body></html>`);
console.log("Excel Facto: acceso, formulario, límites de vista, totales y bloqueo de errores verificados.");
