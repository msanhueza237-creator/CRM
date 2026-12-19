import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { scotiabankIdentity } from "../supabase/functions/accounting-center/scotiabank-identity.ts";
import {
  bancoEstadoStatementRange,
  bankIsoDate,
  bankMoney,
} from "../supabase/functions/accounting-center/bank-normalizers.ts";
import {
  looksLikeMercadoPagoExport,
  parseMercadoPagoSheets,
} from "../supabase/functions/accounting-center/mercado-pago-normalizer.ts";
import {
  buildSuggestedAllocationPlan,
  extractChileanTaxIds,
  rankReconciliationCandidates,
  reconciliationEntryKeys,
  selectUniqueExactReconciliation,
  selectVerifiedExactAllocation,
} from "../supabase/functions/accounting-center/reconciliation-engine.ts";
import { normalizeAccountingReconciliationProposal } from "../src/modules/accounting/reconciliationCompatibility.ts";
import {
  filterAndSortReconciliationTransactions,
  identifyPayrollEmployee as identifyPayrollEmployeeInUi,
  matchingPostedPayrollDuplicate,
  reconciliationDocumentCandidates,
} from "../src/modules/accounting/reconciliationSearch.ts";
import { buildFactoCurrentStateAdjustment } from "../supabase/functions/accounting-center/facto-current-state.ts";
import {
  analyzeFactoReceivablesSnapshot,
  isVerifiedFactoReceivableBalanceSource,
} from "../supabase/functions/accounting-center/facto-receivables.ts";
import {
  identifyPayrollEmployee,
  protectedPayrollClassification,
} from "../supabase/functions/accounting-center/payroll-employees.ts";

const migration = (await readFile(new URL("../supabase/accounting_center.sql", import.meta.url), "utf8"))
  .replace(/create extension if not exists pgcrypto;/i, "");
const factoHistoryMigration = await readFile(new URL("../supabase/accounting_facto_history.sql", import.meta.url), "utf8");
const factoExcelMigration = await readFile(new URL("../supabase/accounting_facto_excel_imports.sql", import.meta.url), "utf8");
const factoCheckSettlementMigration = await readFile(new URL("../supabase/accounting_facto_check_settlements.sql", import.meta.url), "utf8");
const factoOutstandingSnapshotMigration = await readFile(new URL("../supabase/accounting_facto_outstanding_snapshot.sql", import.meta.url), "utf8");
const controlsRefreshFix = await readFile(new URL("../supabase/accounting_control_findings_refresh_fix.sql", import.meta.url), "utf8");
const bankRealityMigration = await readFile(new URL("../supabase/accounting_bank_reality.sql", import.meta.url), "utf8");
const factoReceivablesBrowserMigration = await readFile(new URL("../supabase/facto_receivables_browser_sync.sql", import.meta.url), "utf8");
const bankTraceabilityMigration = await readFile(new URL("../supabase/accounting_bank_traceability_reality.sql", import.meta.url), "utf8");
const factoLiveReceivablesMigration = await readFile(new URL("../supabase/accounting_facto_receivables_live_state.sql", import.meta.url), "utf8");
const sislaLoanMigration = await readFile(new URL("../supabase/accounting_reclassify_sisla_loan_repayment.sql", import.meta.url), "utf8");
const edgeSource = await readFile(new URL("../supabase/functions/accounting-center/index.ts", import.meta.url), "utf8");
const documentNormalizer = await readFile(new URL("../supabase/functions/accounting-center/facto-document-normalization.ts", import.meta.url), "utf8");
const parserSource = await readFile(new URL("../supabase/functions/accounting-center/bank-parsers.ts", import.meta.url), "utf8");
const factoExcelParserSource = await readFile(new URL("../supabase/functions/accounting-center/facto-excel-parsers.ts", import.meta.url), "utf8");
const pageSource = await readFile(new URL("../src/modules/accounting/AccountingCenterPage.tsx", import.meta.url), "utf8");
const agentHubSource = await readFile(new URL("../supabase/functions/crm-agent/index.ts", import.meta.url), "utf8");
const copilotSource = await readFile(new URL("../supabase/functions/crm-copilot/index.ts", import.meta.url), "utf8");

assert.match(edgeSource, /route === "facto\/sync"/);
assert.match(edgeSource, /route === "facto-receivables\/preview"/);
assert.match(edgeSource, /route === "facto-receivables\/apply"/);
assert.match(edgeSource, /accounting_apply_facto_receivables_sync_run/);
assert.match(edgeSource, /accounting_request_facto_receivables_preview/);
assert.match(agentHubSource, /operation === "facto-receivables\/stage"/);
assert.match(agentHubSource, /operation === "facto-receivables\/claim"/);
assert.match(agentHubSource, /operation === "facto-receivables\/finalize"/);
assert.match(copilotSource, /mentionsFactoReceivablesSync/);
assert.match(copilotSource, /toolName: "preview_facto_receivables"/);
assert.match(pageSource, /Previsualizar cobranza Facto/);
assert.match(factoReceivablesBrowserMigration, /integration_sync_items/);
assert.match(factoReceivablesBrowserMigration, /claim_facto_receivables_sync_task/);
assert.match(factoReceivablesBrowserMigration, /accounting_request_facto_receivables_preview/);
assert.match(factoReceivablesBrowserMigration, /bank_movements_created', 0/);
assert.match(factoReceivablesBrowserMigration, /journal_entries_created', 0/);
assert.match(edgeSource, /route === "facto\/cost-entry"/);
assert.match(edgeSource, /facto-cost:/);
assert.match(edgeSource, /sourceModule: "facto_accounting_entry"/);
assert.match(edgeSource, /facto_account_code: "5101"/);
assert.match(edgeSource, /facto_account_code: "1201"/);
assert.match(edgeSource, /route === "facto-excel\/preview"/);
assert.match(edgeSource, /route === "facto-excel\/confirm"/);
assert.match(edgeSource, /accounting_payment_events/);
assert.match(edgeSource, /existingFactoExcelDuplicates/);
assert.match(edgeSource, /expectedBankAccount\(rest, entityId, "BancoEstado"\)/);
assert.match(edgeSource, /accounting_facto_sync_runs/);
assert.match(edgeSource, /accounting_facto_sync_records/);
assert.match(edgeSource, /fromDate/);
assert.match(edgeSource, /selectAllRows/);
assert.match(edgeSource, /facto:.*purchase.*sale|facto:.*sale.*purchase/);
assert.match(edgeSource, /\["documents", "purchase_documents", "document_details", "purchase_document_details"\]/);
assert.match(documentNormalizer, /receiver_legal_name/);
assert.match(documentNormalizer, /issuer_name/);
assert.match(documentNormalizer, /issuer_tax_id_code/);
assert.match(documentNormalizer, /taxes_amount/);
assert.match(documentNormalizer, /Consumidor final/);
assert.match(edgeSource, /backups = backupKeys\.size/);
assert.match(controlsRefreshFix, /is not distinct from/);
assert.match(controlsRefreshFix, /accounting_refresh_controls/);
assert.match(edgeSource, /route === "foreign-trade\/sync"/);
assert.match(edgeSource, /route === "accounts\/create"/);
assert.match(edgeSource, /route === "imports\/preview"/);
assert.match(edgeSource, /existingBankDuplicateRows/);
assert.match(edgeSource, /bankSemanticKey/);
assert.match(edgeSource, /postImportedBankFlow/);
assert.match(edgeSource, /amount <= 2000000/);
assert.match(edgeSource, /bank-balances\/confirm/);
assert.match(edgeSource, /bank-payroll-known-employee:/);
assert.match(edgeSource, /employee_tax_id/);
assert.match(edgeSource, /archivo_origen/);
assert.match(edgeSource, /netResult/);
assert.match(edgeSource, /offset \+= pageSize/);
assert.match(edgeSource, /suggestedExchangeRate/);
assert.match(edgeSource, /Ingresa un tipo de cambio .*\/CLP válido/);
assert.match(edgeSource, /route === "reconciliation\/confirm"/);
assert.match(edgeSource, /route === "reconciliation\/payroll"/);
assert.match(edgeSource, /route === "reconciliation\/exact-preview"/);
assert.match(edgeSource, /route === "reconciliation\/exact-confirm"/);
assert.match(edgeSource, /route === "reconciliation\/exact-run"/);
assert.match(edgeSource, /facto\.reported_balances_synced/);
assert.match(edgeSource, /analyzeFactoReceivablesSnapshot/);
assert.match(factoLiveReceivablesMigration, /facto\.live_receivables_snapshot_applied/);
assert.match(factoLiveReceivablesMigration, /bank_allocations_unchanged/);
assert.match(factoLiveReceivablesMigration, /portfolio_complete/);
assert.match(factoLiveReceivablesMigration, /v_detail_count <> v_document_count/);
assert.doesNotMatch(factoLiveReceivablesMigration, /v_with_pdf >= v_examined/);

const partialFactoPortfolio = analyzeFactoReceivablesSnapshot({
  authoritative: true,
  mode: "facto_document_pdf",
  as_of: "2026-09-03",
  observed_amount: 474401,
  overdue_amount: 0,
  documents: 4,
  classification_status: "complete",
  unclassified_documents: 0,
  pdf_coverage: {
    percent: 1,
    documents_examined: 418,
    documents_with_pdf: 418,
    documents_with_balance: 4,
  },
  documents_detail: [
    { document_id: "503", observed_amount: 19837, balance_source: "facto_document_pdf" },
    { document_id: "706", observed_amount: 225624, balance_source: "facto_document_pdf" },
    { document_id: "710", observed_amount: 91830, balance_source: "facto_document_pdf" },
    { document_id: "826", observed_amount: 137110, balance_source: "facto_document_pdf" },
  ],
});
assert.equal(partialFactoPortfolio.authoritative, false);
assert.equal(partialFactoPortfolio.detailsVerified, true);
assert.equal(partialFactoPortfolio.canCloseMissing, false);
assert.equal(partialFactoPortfolio.amountClp, 474401);
assert.equal(partialFactoPortfolio.documentCount, 4);
const completeFactoPortfolio = analyzeFactoReceivablesSnapshot({
  authoritative: true,
  portfolio_complete: true,
  mode: "facto_receivables",
  as_of: "2026-09-07",
  observed_amount: 11287934,
  overdue_amount: 11287934,
  documents: 2,
  documents_detail: [
    { document_id: "710", observed_amount: 91830, balance_source: "facto_receivables" },
    { document_id: "820", observed_amount: 11196104, balance_source: "facto_receivables" },
  ],
});
assert.equal(completeFactoPortfolio.authoritative, true);
assert.equal(completeFactoPortfolio.portfolioComplete, true);
assert.equal(completeFactoPortfolio.canCloseMissing, true);
const factoExcelBalances = [19837, 7062, 109480, 100000, 1, 225624, 91830, 1791207, 321885, 1, 545050, 3374177, 473207, 3404824, 378524, 308115, 137110];
const completeFactoExcelPortfolio = analyzeFactoReceivablesSnapshot({
  authoritative: true,
  portfolio_complete: true,
  mode: "facto_excel",
  as_of: "2026-09-07",
  observed_amount: 11287934,
  documents: factoExcelBalances.length,
  documents_detail: factoExcelBalances.map((amount, index) => ({
    document_id: `facto-excel-${index + 1}`,
    observed_amount: amount,
    balance_source: "facto_excel",
  })),
});
assert.equal(completeFactoExcelPortfolio.authoritative, true);
assert.equal(completeFactoExcelPortfolio.documentCount, 17);
assert.equal(completeFactoExcelPortfolio.amountClp, 11287934);
assert.equal(isVerifiedFactoReceivableBalanceSource("facto_excel"), true);
assert.equal(isVerifiedFactoReceivableBalanceSource("facto_document_pdf"), true);
assert.equal(isVerifiedFactoReceivableBalanceSource("unknown_source"), false);
assert.equal(analyzeFactoReceivablesSnapshot({
  authoritative: true,
  portfolio_complete: true,
  mode: "facto_receivables",
  observed_amount: 200,
  documents: 2,
  documents_detail: [
    { document_id: "duplicated", observed_amount: 100, balance_source: "facto_receivables" },
    { document_id: "duplicated", observed_amount: 100, balance_source: "facto_receivables" },
  ],
}).canCloseMissing, false);
assert.equal(analyzeFactoReceivablesSnapshot({
  authoritative: true,
  mode: "facto_document_pdf",
  classification_status: "complete",
  unclassified_documents: 0,
  pdf_coverage: { percent: 0.8, documents_examined: 100, documents_with_pdf: 80, documents_with_balance: 1 },
  documents_detail: [{ document_id: "1" }],
}).canCloseMissing, false);
assert.match(pageSource, /Pendientes en Facto/);
assert.match(pageSource, /Banco conciliado:/);
assert.match(edgeSource, /autoReconcileExact/);
assert.match(edgeSource, /route === "ledger\/coverage"/);
assert.match(edgeSource, /route === "ledger\/prepare"/);
assert.match(edgeSource, /route === "ledger\/payroll-accruals"/);
assert.match(edgeSource, /route === "ledger\/verified-classifications"/);
assert.match(edgeSource, /route === "ledger\/facto-check-settlements"/);
assert.match(edgeSource, /route === "ledger\/facto-current-state"/);
assert.match(edgeSource, /representedSourceDocumentIds/);
assert.match(edgeSource, /accountedSourceDocumentIds/);
assert.match(edgeSource, /status: "posted"/);
assert.match(edgeSource, /physicalCheckBusinessKey/);
assert.match(edgeSource, /facto-check-receivable:/);
assert.match(edgeSource, /facto-check-opening:/);
assert.match(edgeSource, /sales_opening_receivable/);
assert.match(edgeSource, /no es venta del ejercicio 2026/);
assert.match(edgeSource, /bank-reconciliation:/);
assert.match(factoCheckSettlementMigration, /source_business_key/);
assert.match(factoCheckSettlementMigration, /accounting_reconciliation_check_target_uidx/);
assert.match(factoOutstandingSnapshotMigration, /accounting_apply_facto_outstanding_snapshot/);
assert.match(factoOutstandingSnapshotMigration, /portfolio_complete/);
assert.match(factoOutstandingSnapshotMigration, /coverage_from/);
assert.match(factoOutstandingSnapshotMigration, /No crea evidencia ni conciliaciones bancarias/);
assert.match(edgeSource, /bank-payroll-settlement:/);
assert.match(edgeSource, /bank-internal-transfer:/);
assert.match(edgeSource, /verified_payroll_description/);
assert.match(edgeSource, /exact_own_company_pair/);
assert.match(edgeSource, /ensureFactoWorkbookDocument/);
assert.match(edgeSource, /publishFactoExcelReceivablesSnapshot/);
assert.match(edgeSource, /factoOpenBalanceKind/);
assert.match(factoExcelParserSource, /balance_kind/);
assert.match(factoExcelParserSource, /adjustment_documents/);
assert.match(edgeSource, /facto-workbook:/);
assert.match(edgeSource, /batch\.status === "imported"/);
assert.match(edgeSource, /bank-transaction:/);
assert.match(edgeSource, /bank-statement-balance:/);
assert.match(edgeSource, /suspense_liability/);
assert.match(edgeSource, /accountCode = source === "BANCO_ESTADO"/);
assert.match(bankRealityMigration, /bank_bancoestado_clp/);
assert.match(bankRealityMigration, /payroll_expense/);
assert.match(bankRealityMigration, /status='portfolio'/);
assert.doesNotMatch(bankRealityMigration, /status in \('portfolio','deposited'\)/);
assert.match(edgeSource, /Cache-Control.*no-store/s);
assert.match(sislaLoanMigration, /22000000/);
assert.match(sislaLoanMigration, /loan_repayment_sisla/);
assert.match(sislaLoanMigration, /classification_locked/);
assert.match(sislaLoanMigration, /related_party_loan_payable/);
assert.match(edgeSource, /profitabilityCertified: false/);
assert.match(edgeSource, /buildDashboardAnalytics/);
assert.match(edgeSource, /payroll_contributions_expense/);
assert.match(edgeSource, /expenseBreakdown/);
assert.match(edgeSource, /accounting_income_statement/);
assert.match(edgeSource, /salesWithExactCost/);
assert.match(edgeSource, /dashboard ledger detail unavailable/);
assert.match(edgeSource, /accounting_journal_lines\?select=account_id,debit_clp,credit_clp/);
assert.match(edgeSource, /Esto no confirma que falte en Facto/);
assert.match(edgeSource, /Los costos pendientes en el CRM no equivalen a costo cero en Facto/);
assert.match(edgeSource, /basis,/);
assert.match(pageSource, /Alcance de la lectura/);
assert.match(edgeSource, /source_type,accounting_journal_lines/);
assert.match(edgeSource, /previouslyAllocated/);
assert.match(edgeSource, /saldo disponible del movimiento bancario/);
assert.match(edgeSource, /route === "checks\/create"/);
assert.match(edgeSource, /accounting_create_journal_entry/);
assert.match(edgeSource, /saldo_acumulado_clp/);
assert.match(parserSource, /banco_estado/);
assert.match(parserSource, /scotiabank/);
assert.match(parserSource, /mercado_pago/);
assert.match(parserSource, /fingerprint/);
assert.match(parserSource, /parseMercadoPagoSheets/);
assert.match(parserSource, /findBankTable\(workbook, \["movimientos", "registros"\]/);
assert.match(parserSource, /findBankTable\(workbook, \["data", "movimientos", "registros"\]/);
assert.match(parserSource, /findHeaderAliases/);
assert.match(parserSource, /compactLabel/);
assert.match(parserSource, /"numero documento", "n operacion", "numero operacion"/);
assert.match(bankTraceabilityMigration, /accounting_bank_balance_snapshots/);
assert.match(bankTraceabilityMigration, /v_duplicate_count <> 39/);
assert.match(bankTraceabilityMigration, /bank\.import_semantic_duplicates_corrected/);
assert.match(bankTraceabilityMigration, /Sisla Muñoz/);
assert.match(bankTraceabilityMigration, /7733234/);
assert.match(bankTraceabilityMigration, /476138/);

const mercadoPagoSpanish = parseMercadoPagoSheets([{
  name: "Sheet0",
  rows: [
    ["Fecha de Pago", "Tipo de Operación", "Número de Movimiento", "Operación Relacionada", "Importe"],
    ["2026-08-05T16:15:58Z", "Cobro", "2379586829368", "172235876428", 11163],
    ["2026-08-05T16:15:58Z", "Costo de Mercado Pago", "2379586829370", "172235876428", -424],
    ["2026-08-05T16:15:58Z", "Movimiento General", "2379586829371", "172235876428", 0],
  ],
}]);
assert.equal(mercadoPagoSpanish.rows.length, 2);
assert.equal(mercadoPagoSpanish.currency, "CLP");
assert.equal(mercadoPagoSpanish.rows[0].transaction_date, "2026-08-05");
assert.equal(mercadoPagoSpanish.rows[0].operation_number, "2379586829368");
assert.equal(mercadoPagoSpanish.rows[0].reference, "172235876428");
assert.equal(mercadoPagoSpanish.rows[0].credit, 11163);
assert.equal(mercadoPagoSpanish.rows[1].debit, 424);
assert.equal(looksLikeMercadoPagoExport([
  "Fecha de Pago", "Tipo de Operación", "Número de Movimiento", "Operación Relacionada", "Importe",
]), true);

const mercadoPagoEnglish = parseMercadoPagoSheets([{
  name: "Release report",
  rows: [
    ["Release date", "Transaction type", "Movement type", "Transaction ID", "Transaction net amount", "Currency description", "MP processing fee", "Store name"],
    ["2026-07-15", "Payment", "Money release", "MP-100", 25000, "CLP", 950, "Climactiva"],
  ],
}]);
assert.equal(mercadoPagoEnglish.rows.length, 1);
assert.equal(mercadoPagoEnglish.rows[0].description, "Money release - Payment - Climactiva");
assert.equal(mercadoPagoEnglish.rows[0].reference, "Comisión: 950");
assert.match(factoExcelParserSource, /facto_unpaid_documents/);
assert.match(factoExcelParserSource, /facto_checks_banco_estado/);
assert.match(factoExcelParserSource, /facto_cash_scotiabank/);
assert.match(factoExcelParserSource, /facto_cash_mercado_pago/);
assert.match(factoExcelParserSource, /nota de credito/);
assert.match(factoExcelParserSource, /includes\("extranjera"\)/);
assert.match(pageSource, /Balance de 8 columnas/);
assert.match(pageSource, /Pérdidas del período/);
assert.match(pageSource, /Disponible bancario verificado/);
assert.match(pageSource, /Estado de Resultados/);
assert.match(pageSource, /Flujo de Caja bancario/);
assert.match(pageSource, /Nueva cuenta/);
assert.match(pageSource, /Factura, pago, movimiento bancario, conciliación y asiento/);
assert.match(pageSource, /Carga histórica con respaldo/);
assert.match(pageSource, /2026-01-01/);
assert.match(pageSource, /Documentos impagos · por cobrar y por pagar/);
assert.match(pageSource, /Cheques Facto · flujo BancoEstado/);
assert.match(pageSource, /Importar cartola real/);
assert.match(pageSource, /Descargar cartola original/);
assert.match(pageSource, /accounting-bank-history/);
assert.match(pageSource, /Se conservará el monto original y se guardará su equivalente contable en CLP/);
assert.match(pageSource, /Usar propuesta/);
assert.match(pageSource, /Buscar en todos los documentos abiertos/);
assert.match(pageSource, /Asignar a sueldos/);
assert.match(pageSource, /Conciliar coincidencias exactas/);
assert.match(pageSource, /Detección automática/);
assert.match(pageSource, /Preparar libro/);
assert.match(pageSource, /Rentabilidad todavía no certificada/);
assert.match(pageSource, /Posición y desempeño financiero/);
assert.match(pageSource, /Ventas, costos y resultado/);
assert.match(pageSource, /Cobertura del costo/);
assert.match(pageSource, /Sueldos y obligaciones previsionales/);
assert.match(pageSource, /PREVIRED \/ cotizaciones/);
assert.match(pageSource, /ya están incluidos una sola vez/);
assert.match(pageSource, /fallbackDashboard/);
assert.match(pageSource, /ReconciliationErrorBoundary/);
assert.match(pageSource, /No se pudo mostrar esta propuesta/);

const orderedMovements = filterAndSortReconciliationTransactions([
  {
    id: "movement-marco", bank_account_id: "bank", transaction_date: "2026-08-31", value_date: null,
    description: "TEF 15427713-7 Marco Emilio Sanhueza", reference: "5807565278", operation_number: null,
    debit: 153040, credit: 0, amount: -153040, balance: null, currency: "CLP", exchange_rate: 1,
    amount_clp: -153040, reconciliation_status: "unmatched", metadata: {},
  },
  {
    id: "movement-sisla", bank_account_id: "bank", transaction_date: "2026-07-29", value_date: null,
    description: "TEF 14186473-4 Sisla Muñoz", reference: "5807577526", operation_number: null,
    debit: 500000, credit: 0, amount: -500000, balance: null, currency: "CLP", exchange_rate: 1,
    amount_clp: -500000, reconciliation_status: "unmatched", metadata: {},
  },
], { query: "marco sanh", from: "2026-08-01", to: "2026-08-31", sort: "name-asc" });
assert.deepEqual(orderedMovements.map((movement) => movement.id), ["movement-marco"]);
assert.equal(filterAndSortReconciliationTransactions(orderedMovements, {
  query: "31/08/2026", from: "", to: "", sort: "date-desc",
}).length, 1);
assert.equal(identifyPayrollEmployeeInUi("TEF 15427713-7 Marco Emilio Sa")?.key, "marco");
assert.equal(matchingPostedPayrollDuplicate(orderedMovements[0], [{
  ...orderedMovements[0],
  id: "movement-marco-posted",
  reconciliation_status: "matched",
  metadata: { verified_classification: "salary_marco" },
}])?.id, "movement-marco-posted");
assert.equal(identifyPayrollEmployee("TEF 14186473-4 Sisla Munoz")?.key, "sisla");
assert.match(protectedPayrollClassification({
  classification_locked: true,
  verified_classification: "loan_repayment_sisla",
})?.message || "", /devolución de préstamo/i);

const searchedDocuments = reconciliationDocumentCandidates({
  proposalCandidates: [{
    targetType: "receivable",
    targetId: "marba",
    score: 0.26,
    confidence: "possible",
    suggestedAmount: 219527,
    evidence: ["Posible pago parcial"],
    dateDifferenceDays: 2,
    signals: { taxId: false, document: false, name: 0.2, date: true, amount: "partial" },
    candidate: {
      id: "marba", customer_name: "MARBA - Refrigeración, Aire Acondicionado SPA", customer_tax_id: "76.919.986-1",
      document_number: "1549", issued_on: "2026-08-24", due_on: null, original_amount_clp: 473207,
      paid_amount_clp: 0, balance_clp: 473207, reported_paid_amount_clp: null, reported_balance_clp: null,
      reported_at: null, reported_source_batch_id: null, status: "pending", currency: "CLP",
    },
  }],
  receivables: [{
    id: "acondiparts", customer_name: "Acondiparts Center SPA", customer_tax_id: "77.111.222-3",
    document_number: "1550", issued_on: "2026-08-28", due_on: null, original_amount_clp: 500000,
    paid_amount_clp: 0, balance_clp: 500000, reported_paid_amount_clp: null, reported_balance_clp: null,
    reported_at: null, reported_source_batch_id: null, status: "pending", currency: "CLP",
  }],
  payables: [],
  incoming: true,
  query: "acondi",
  remainingAmount: 219527,
  sort: "relevance",
});
assert.deepEqual(searchedDocuments.map((candidate) => candidate.targetId), ["acondiparts", "marba"]);
assert.equal(searchedDocuments[0].signals.amount, "partial");

const paidInFacto = {
  ...searchedDocuments[0].candidate, status: "paid", customer_tax_id: "123456785",
  reported_at: "2026-10-01", reported_source_batch_id: "batch", reported_balance_clp: 0,
  reported_paid_amount_clp: 500000,
};
const incomingTransfer = {
  ...orderedMovements[0], amount_clp: 500000, transaction_date: "2026-09-01",
  description: "TEF 12.345.678-5 Cliente", reconciliation_status: "unmatched",
};
const searchPaid = (document = {}, transaction = {}, overrides = {}) => reconciliationDocumentCandidates({
  proposalCandidates: [], receivables: [{ ...paidInFacto, ...document }], payables: [],
  transaction: { ...incomingTransfer, ...transaction },
  incoming: true, query: paidInFacto.document_number, remainingAmount: 500000, sort: "relevance", ...overrides,
});
const paidMatch = searchPaid();
assert.equal(paidMatch.length, 1);
assert.equal(paidMatch[0].suggestedAmount, 500000);
assert.equal(paidMatch[0].confidence, "possible");
assert.match(paidMatch[0].evidence.join(" "), /Pagada en Facto/);
for (const invalid of [
  { reported_balance_clp: null }, { reported_paid_amount_clp: 0 }, { reported_source_batch_id: null },
  { paid_amount_clp: 500000, balance_clp: 0 }, { paid_amount_clp: 1 }, { currency: "USD" },
  { status: "voided" }, { status: "written_off" }, { customer_tax_id: null },
]) assert.equal(searchPaid(invalid).length, 0);
for (const invalid of [
  { reconciliation_status: "matched" }, { reconciliation_status: "ignored" }, { metadata: { classification_locked: true } },
  { transaction_date: "2026-08-27" }, { amount_clp: 499999 }, { currency: "USD" },
  { description: "TEF 123456785" }, { description: "TEF 76.919.986-1" },
]) assert.equal(searchPaid({}, invalid).length, 0);
for (const invalid of [
  { query: "" }, { query: "155" }, { query: "acondi" }, { remainingAmount: 1000 }, { transaction: undefined },
  { incoming: false, payables: [paidInFacto] },
]) assert.equal(searchPaid({}, {}, invalid).length, 0);

const legacyProposal = normalizeAccountingReconciliationProposal({
  transaction: {
    id: "legacy-transaction",
    amount_clp: 500000,
    transaction_date: "2026-07-29",
    description: "TEF 15427713-7 MARCO SANHUEZA",
  },
  candidates: [{
    targetType: "receivable",
    targetId: "legacy-receivable",
    score: 0.82,
    confidence: "high",
    suggestedAmount: 300000,
    candidate: {
      id: "legacy-receivable",
      customer_name: "Cliente prueba",
      document_number: "1001",
      balance_clp: 300000,
    },
  }],
});
assert.equal(legacyProposal.remainingAmount, 500000);
assert.deepEqual(legacyProposal.candidates[0].evidence, []);
assert.equal(legacyProposal.candidates[0].signals.amount, "over");
assert.equal(legacyProposal.suggestedPlan, null);

const currentProposal = normalizeAccountingReconciliationProposal({
  transaction: {
    id: "current-transaction",
    amount_clp: -500000,
    transaction_date: "2026-07-29",
    description: "TEF proveedor",
  },
  candidates: [{
    targetType: "payable",
    targetId: "current-payable",
    score: 0.78,
    document: {
      targetId: "current-payable",
      counterpartyName: "Proveedor prueba",
      counterpartyTaxId: "76.123.456-7",
      raw: {
        id: "current-payable",
        document_number: "F-200",
        balance_clp: 604388,
      },
    },
  }],
});
assert.equal(currentProposal.candidates[0].candidate.id, "current-payable");
assert.equal(currentProposal.candidates[0].candidate.document_number, "F-200");
assert.equal(currentProposal.candidates[0].candidate.balance_clp, 604388);
assert.equal(currentProposal.candidates[0].candidate.supplier_name, "Proveedor prueba");
assert.equal(currentProposal.candidates[0].candidate.supplier_tax_id, "76.123.456-7");
assert.deepEqual(currentProposal.candidates[0].evidence, []);

const incompleteProposal = normalizeAccountingReconciliationProposal({
  transaction: { id: "incomplete-transaction", amount_clp: 1000 },
  candidates: [{ targetType: "receivable", targetId: "incomplete-receivable", candidate: {} }],
});
assert.equal(incompleteProposal.transaction.description, "Movimiento bancario sin descripción");
assert.equal(incompleteProposal.candidates[0].candidate.document_number, "Sin folio");
assert.equal(incompleteProposal.candidates[0].candidate.customer_name, "Cliente sin identificar");
assert.match(pageSource, /Permite pagos parciales, varias facturas por pago y varios abonos por factura/);

const bancoEstadoRange = bancoEstadoStatementRange([
  ["Fecha Inicio", "", "", "", "11/03/2026"],
  ["Fecha Final", "", "", "", "08/06/2026"],
]);
assert.deepEqual(bancoEstadoRange, { from: "2026-03-11", to: "2026-06-08", defaultYear: 2026 });
assert.equal(bankIsoDate("11/03", bancoEstadoRange), "2026-03-11");
assert.equal(bankIsoDate("08/06", bancoEstadoRange), "2026-06-08");
assert.equal(bankIsoDate("13/03", bancoEstadoRange), "2026-03-13");
assert.equal(bankMoney("$204.250"), 204250);
assert.equal(bankMoney("$5,000,000"), 5000000);
assert.equal(bankMoney("US$1,25"), 1.25);

const scotiaLine = [
  ["Nombre Empresa", "Empresa de prueba"], ["Número Línea", "001234567"],
  ["Fecha Consulta", "14-12-2026"], ["Moneda", "USD"],
  ["Fecha Desde", "01-12-2026"], ["Fecha Hasta", "11-12-2026"],
  ["Retenciones", "0"], ["Monto Autorizado", "101.25"], ["Monto Utilizado", ""],
  ["Saldo Disponible", "101.25"],
];
const identifyLine = metadata => scotiabankIdentity([
  ...metadata,
  ["Fecha", "Descripción", "Sucursal", "N° Doc.", "Cargos", "Abonos", "Saldo"],
  ["11-12-2026", "Abono", "", "", "", "100", "101.25"],
], metadata.length);
const replaceField = (key, value) => scotiaLine.map(row => row[0] === key ? [key, value] : row);
assert.deepEqual(identifyLine(scotiaLine), { currency: "USD", account_hint: "001234567", requires_existing_account: true });
assert.equal(identifyLine(replaceField("Monto Utilizado", 0)).currency, "USD");
assert.equal(identifyLine(scotiaLine.map(row => row[0] === "Monto Utilizado" ? [row[0]] : row)).currency, "USD");
assert.throws(() => identifyLine(replaceField("Moneda", "CLP")), /vacío: monto utilizado/);
assert.throws(() => identifyLine(scotiaLine.filter(row => row[0] !== "Monto Utilizado")), /ausente o ambiguo/);
assert.throws(() => identifyLine([...scotiaLine, ["Monto Utilizado", "0"]]), /ausente o ambiguo/);
assert.throws(() => identifyLine([...scotiaLine, ["Número Cuenta", "1234567"]]), /mezcla/);
assert.throws(() => identifyLine(scotiaLine.map(row => row[0] === "Monto Utilizado" ? [...row, "123"] : row)), /valores adicionales/);
for (const key of ["Número Línea", "Moneda", "Fecha Desde", "Saldo Disponible", "Monto Autorizado"]) {
  assert.throws(() => identifyLine(replaceField(key, "")), /vacío/);
}

const reconciliationTransaction = {
  amountClp: 1_500_000,
  transactionDate: "2026-07-29",
  description: "TEF 77724382-9 IMPORTADORA LATIN CHILE",
  reference: "Pago facturas",
  operationNumber: "580760089",
};
assert.deepEqual(extractChileanTaxIds(reconciliationTransaction.description), ["777243829"]);
const reconciliationDocuments = [
  {
    targetType: "receivable",
    targetId: "00000000-0000-4000-8000-000000000101",
    counterpartyName: "Importadora Latin Chile Limitada",
    counterpartyTaxId: "77.724.382-9",
    documentNumber: "F-100",
    issuedOn: "2026-07-01",
    dueOn: "2026-07-29",
    balanceClp: 1_000_000,
    raw: { id: "first" },
  },
  {
    targetType: "receivable",
    targetId: "00000000-0000-4000-8000-000000000102",
    counterpartyName: "Importadora Latin Chile Ltda",
    counterpartyTaxId: "77.724.382-9",
    documentNumber: "F-101",
    issuedOn: "2026-07-10",
    dueOn: "2026-08-10",
    balanceClp: 800_000,
    raw: { id: "second" },
  },
  {
    targetType: "receivable",
    targetId: "00000000-0000-4000-8000-000000000103",
    counterpartyName: "Cliente sin relación",
    counterpartyTaxId: "76.411.321-7",
    documentNumber: "F-999",
    issuedOn: "2026-07-29",
    dueOn: "2026-07-29",
    balanceClp: 1_500_000,
    raw: { id: "unrelated" },
  },
];
const rankedReconciliation = rankReconciliationCandidates(reconciliationTransaction, reconciliationDocuments, 1_500_000);
assert.equal(rankedReconciliation[0].signals.taxId, true);
assert.equal(rankedReconciliation[0].confidence, "high");
assert.ok(rankedReconciliation[0].evidence.includes("RUT exacto"));
const multiInvoicePlan = buildSuggestedAllocationPlan(rankedReconciliation, 1_500_000);
assert.ok(multiInvoicePlan);
assert.equal(multiInvoicePlan.links.length, 2);
assert.deepEqual(multiInvoicePlan.links.map((link) => link.amount), [1_000_000, 500_000]);

const partialRank = rankReconciliationCandidates(
  { ...reconciliationTransaction, amountClp: 300_000 },
  [reconciliationDocuments[0]],
  300_000,
);
assert.equal(partialRank[0].signals.amount, "partial");
assert.equal(partialRank[0].suggestedAmount, 300_000);
assert.ok(partialRank[0].evidence.includes("Posible pago parcial"));

const factoCurrentState = buildFactoCurrentStateAdjustment({
  currentReceivablesClp: 86_297_839,
  targetReceivablesClp: 13_643_913,
  currentPayablesClp: 31_121_939.19,
  targetPayablesClp: 12_707_744.19,
});
assert.equal(factoCurrentState.receivablesDelta, -72_653_926);
assert.equal(factoCurrentState.payablesDelta, -18_414_195);
assert.equal(factoCurrentState.lines.length, 4);
assert.equal(
  factoCurrentState.lines.reduce((sum, line) => sum + line.debit, 0),
  factoCurrentState.lines.reduce((sum, line) => sum + line.credit, 0),
);
assert.deepEqual(
  factoCurrentState.lines.map((line) => line.classification),
  ["suspense_asset", "receivables", "payables", "suspense_liability"],
);
const factoCurrentStateRestore = buildFactoCurrentStateAdjustment({
  currentReceivablesClp: 100,
  targetReceivablesClp: 250,
  currentPayablesClp: 100,
  targetPayablesClp: 175,
});
assert.deepEqual(
  factoCurrentStateRestore.lines.map((line) => line.classification),
  ["receivables", "suspense_asset", "suspense_liability", "payables"],
);

const exactRank = rankReconciliationCandidates(
  { ...reconciliationTransaction, amountClp: 1_000_000, reference: "F-100" },
  [reconciliationDocuments[0]],
  1_000_000,
);
assert.equal(exactRank[0].confidence, "exact");
assert.equal(exactRank[0].signals.document, true);
const exactSelection = selectUniqueExactReconciliation(exactRank, 1_000_000);
assert.ok(exactSelection);
assert.equal(exactSelection.candidate.targetId, reconciliationDocuments[0].targetId);
assert.match(exactSelection.reason, /coinciden exactamente/i);

const ambiguousExactRank = rankReconciliationCandidates(
  { ...reconciliationTransaction, amountClp: 1_000_000, reference: "F-100" },
  [reconciliationDocuments[0], { ...reconciliationDocuments[0], targetId: "00000000-0000-4000-8000-000000000104" }],
  1_000_000,
);
assert.equal(selectUniqueExactReconciliation(ambiguousExactRank, 1_000_000), null);
assert.equal(selectUniqueExactReconciliation(partialRank, 300_000), null);

const verifiedExactSelection = selectVerifiedExactAllocation(exactRank, 1_000_000);
assert.ok(verifiedExactSelection);
assert.deepEqual(verifiedExactSelection.links, [{
  targetType: "receivable",
  targetId: reconciliationDocuments[0].targetId,
  amount: 1_000_000,
}]);

const taxOnlyExactWithSeveralOpenDocuments = rankReconciliationCandidates(
  { ...reconciliationTransaction, amountClp: 1_000_000, reference: "Pago facturas" },
  reconciliationDocuments.slice(0, 2),
  1_000_000,
);
assert.equal(selectVerifiedExactAllocation(taxOnlyExactWithSeveralOpenDocuments, 1_000_000), null);

const verifiedPartialSelection = selectVerifiedExactAllocation(partialRank, 300_000);
assert.ok(verifiedPartialSelection);
assert.deepEqual(verifiedPartialSelection.links, [{
  targetType: "receivable",
  targetId: reconciliationDocuments[0].targetId,
  amount: 300_000,
}]);
assert.match(verifiedPartialSelection.reason, /abono parcial verificable/i);

const ambiguousPartialRank = rankReconciliationCandidates(
  { ...reconciliationTransaction, amountClp: 300_000 },
  reconciliationDocuments.slice(0, 2),
  300_000,
);
assert.equal(selectVerifiedExactAllocation(ambiguousPartialRank, 300_000), null);

const multiExactRank = rankReconciliationCandidates(
  { ...reconciliationTransaction, amountClp: 1_800_000 },
  reconciliationDocuments.slice(0, 2),
  1_800_000,
);
const multiExactSelection = selectVerifiedExactAllocation(multiExactRank, 1_800_000);
assert.ok(multiExactSelection);
assert.deepEqual(multiExactSelection.links.map((link) => link.amount), [1_000_000, 800_000]);
assert.match(multiExactSelection.reason, /2 documentos abiertos/i);
assert.equal(selectVerifiedExactAllocation(multiExactRank, 1_700_000), null);

const nameOnlyPartialRank = rankReconciliationCandidates(
  {
    amountClp: 300_000,
    transactionDate: "2026-07-29",
    description: "Importadora Latin Chile Limitada",
    reference: "Pago cliente",
    operationNumber: "580760099",
  },
  [{ ...reconciliationDocuments[0], counterpartyTaxId: "" }],
  300_000,
);
assert.equal(selectVerifiedExactAllocation(nameOnlyPartialRank, 300_000), null);

// A check digit or operation number must never stand in for a supplier invoice.
const shortPurchase = {
  ...reconciliationDocuments[0], targetType: "payable", documentNumber: "4",
  counterpartyTaxId: "", counterpartyName: "Proveedor extranjero", balanceClp: 12_000_000,
};
for (const description of ["TEF 12.345.678-4 tercero", "TEF 12345678-4 tercero", "pago 4", "Factura 4"]) {
  const candidates = rankReconciliationCandidates(
    { ...reconciliationTransaction, description, reference: null, operationNumber: "4" },
    [shortPurchase], 300_000,
  );
  assert.ok(!candidates.some(candidate => candidate.signals.document));
  assert.equal(selectVerifiedExactAllocation(candidates, 300_000), null);
}
const shortWithRut = rankReconciliationCandidates(
  { ...reconciliationTransaction, reference: "Factura N° 4" },
  [{ ...reconciliationDocuments[0], documentNumber: "4" }], 1_000_000,
);
assert.equal(shortWithRut[0].signals.document, true);
assert.ok(selectVerifiedExactAllocation(shortWithRut, 1_000_000));
for (const transactionDate of ["2026-06-30", "2026-02-30", ""]) {
  for (const amount of [300_000, 1_000_000]) {
    const candidates = rankReconciliationCandidates(
      { ...reconciliationTransaction, transactionDate, reference: "F-100" }, [reconciliationDocuments[0]], amount,
    );
    assert.ok(candidates[0].signals.requiresReview);
    assert.equal(buildSuggestedAllocationPlan(candidates, amount), null);
    assert.equal(selectUniqueExactReconciliation(candidates, amount), null);
    assert.equal(selectVerifiedExactAllocation(candidates, amount), null);
  }
}
const differentPayer = rankReconciliationCandidates(
  { ...reconciliationTransaction, reference: "F-999" }, [reconciliationDocuments[2]], 1_500_000,
);
assert.ok(differentPayer[0].signals.requiresReview);
assert.equal(selectVerifiedExactAllocation(differentPayer, 1_500_000), null);
assert.equal(buildSuggestedAllocationPlan(differentPayer, 1_500_000), null);
const bankNumberOnly = rankReconciliationCandidates(
  { ...reconciliationTransaction, description: "Transferencia", reference: null, operationNumber: "1577" },
  [{ ...reconciliationDocuments[0], documentNumber: "1577" }], 300_000,
);
assert.equal(selectVerifiedExactAllocation(bankNumberOnly, 300_000), null);

const previouslyPosted = { id: "existing", status: "posted", idempotency_key: "clima-import:test", entry_date: "2026-02-01" };
const reviewedLink = {
  id: "verified", status: "confirmed", matched_amount_clp: 1300,
  accounting_bank_transactions: { transaction_date: "2026-02-01", amount_clp: -1300 },
  accounting_reconciliation_links: [{ target_type: "payable", target_reference: "posted-payable:existing", allocated_amount_clp: 1300 }],
};
const entryKeysForTest = reconciliationEntryKeys([previouslyPosted], [reviewedLink, { id: "regular" }]);
assert.ok(entryKeysForTest.has("bank-reconciliation:verified"));
assert.ok(entryKeysForTest.has("clima-import:test"));
assert.ok(!entryKeysForTest.has("bank-reconciliation:regular"));
assert.throws(() => reconciliationEntryKeys([], [reviewedLink]));
assert.throws(() => reconciliationEntryKeys([previouslyPosted], [reviewedLink, reviewedLink]));
assert.throws(() => reconciliationEntryKeys([previouslyPosted], [{ ...reviewedLink, matched_amount_clp: 1234 }]));
assert.throws(() => reconciliationEntryKeys([{ ...previouslyPosted, status: "reversed" }], [reviewedLink]));
assert.throws(() => reconciliationEntryKeys([{ ...previouslyPosted, entry_date: "2026-03-05" }], [reviewedLink]));

// Test after the issue date too: the date guard alone cannot rule out a commission.
for (const [description, reference, operationNumber, folio] of [
  ["Abono - Liberación de dinero", "Comisión: -1443", "123456789", "1443"],
  ["Transferencia", "Comisión: 1443", null, "1443"],
  ["Pago factura", "1443", null, "1443"],
  ["TEF 12.345.678 - 5 Transporte", null, "5", "5"],
  ["TEF 12345678-3 tercero", null, "3", "3"],
  ["Pago factura 2026-03-15", null, null, "2026"],
  ["Pago factura 1443,50", null, null, "1443"],
  ["Pago factura 12.345.678-5", null, null, "12345678"],
  ["Transferencia", null, "1443", "1443"],
]) {
  const ranked = rankReconciliationCandidates(
    { ...reconciliationTransaction, description, reference, operationNumber },
    [{ ...shortPurchase, documentNumber: folio }], 37_972,
  );
  assert.ok(!ranked.some(candidate => candidate.signals.document));
  assert.equal(selectVerifiedExactAllocation(ranked, 37_972), null);
}
for (const reference of ["Factura N° 1443", "Folio: 1443", "Invoice 1443"]) {
  const ranked = rankReconciliationCandidates(
    { ...reconciliationTransaction, description: "Transferencia", reference },
    [{ ...shortPurchase, documentNumber: "1443" }], 37_972,
  );
  assert.ok(selectVerifiedExactAllocation(ranked, 37_972));
}

const db = new PGlite();
const adminId = "00000000-0000-4000-8000-000000000001";

await db.exec(`
  create role authenticated;
  create role service_role;
  create role anon;
  create schema auth;
  create schema storage;
  create type public.app_role as enum ('administrador','vendedor','visualizador');

  create table auth.users (id uuid primary key);
  insert into auth.users(id) values ('${adminId}');

  create table public.profiles (
    id uuid primary key,
    full_name text not null default '',
    role public.app_role not null default 'visualizador',
    active boolean not null default true
  );
  insert into public.profiles(id, full_name, role)
  values ('${adminId}', 'Administración', 'administrador');

  create function auth.uid() returns uuid language sql stable as $$
    select '${adminId}'::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select 'service_role'::text
  $$;
  create function public.current_role() returns public.app_role language sql stable as $$
    select 'administrador'::public.app_role
  $$;

  create table storage.buckets (
    id text primary key,
    name text not null,
    public boolean not null default false,
    file_size_limit bigint,
    allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text not null,
    name text not null
  );
  create table public.accounting_snapshots (id uuid primary key default gen_random_uuid());
`);

const transactionStart = migration.indexOf("begin;");
await db.exec(migration.slice(0, transactionStart));
await db.exec(migration.slice(transactionStart));
await db.exec(factoHistoryMigration);
await db.exec(factoExcelMigration);
await db.exec(factoCheckSettlementMigration);
await db.exec(factoOutstandingSnapshotMigration);
await db.exec(bankRealityMigration);
await db.exec(`
  create table public.integration_connections (
    provider text primary key,
    enabled boolean not null default false,
    read_only boolean not null default true,
    status text not null default 'pending_configuration',
    message text,
    last_checked_at timestamptz,
    last_success_at timestamptz,
    metadata jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
  );
  insert into public.integration_connections(provider, enabled, read_only, status)
  values ('facto', true, true, 'connected');

  create table public.business_agent_tasks (
    id uuid primary key default gen_random_uuid(),
    agent_type text not null,
    action text not null,
    payload jsonb not null default '{}'::jsonb,
    status text not null default 'pending',
    priority smallint not null default 50,
    requested_by uuid references auth.users(id),
    worker_id text,
    lease_token uuid,
    lease_expires_at timestamptz,
    attempts integer not null default 0,
    result jsonb,
    error_code text,
    created_at timestamptz not null default now(),
    started_at timestamptz,
    completed_at timestamptz,
    updated_at timestamptz not null default now()
  );

  create table public.agent_task_events (
    id uuid primary key default gen_random_uuid(),
    task_id uuid not null references public.business_agent_tasks(id) on delete cascade,
    level text not null default 'info',
    stage text not null,
    message text not null,
    metrics jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
  );

  create table public.integration_sync_runs (
    id uuid primary key default gen_random_uuid(),
    provider text not null references public.integration_connections(provider),
    resource text not null,
    status text not null default 'pending' check (status in ('pending','running','completed','partial','failed')),
    read_count integer not null default 0 check (read_count >= 0),
    written_count integer not null default 0 check (written_count >= 0),
    error_code text,
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz not null default now()
  );

  create table public.integration_records (
    id uuid primary key default gen_random_uuid(),
    provider text not null references public.integration_connections(provider),
    resource text not null,
    external_id text not null,
    payload jsonb not null,
    payload_hash text not null,
    observed_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique(provider, resource, external_id)
  );
`);
await db.exec(factoReceivablesBrowserMigration);

const entity = await db.query(`select id from public.accounting_entities where tax_id='77.724.382-9'`);
assert.equal(entity.rows.length, 1);
const entityId = entity.rows[0].id;

const requestedPreview = await db.query(`
  select public.accounting_request_facto_receivables_preview(
    $1::uuid,$2::uuid,'2026-01-01','2026-09-07','development',
    '00000000-0000-4000-8000-000000000090'::uuid
  ) value
`, [entityId, adminId]);
assert.equal(requestedPreview.rows[0].value.status, "pending");
assert.equal(requestedPreview.rows[0].value.mode, "dry_run");
const atomicPreviewRunId = requestedPreview.rows[0].value.runId;
const atomicPreviewTaskId = requestedPreview.rows[0].value.taskId;
const atomicPreviewLinks = await db.query(`
  select r.task_id,t.payload->>'run_id' payload_run_id,
    (select count(*)::int from public.agent_task_events e where e.task_id=t.id) event_count
  from public.integration_sync_runs r
  join public.business_agent_tasks t on t.id=r.task_id
  where r.id=$1
`, [atomicPreviewRunId]);
assert.equal(atomicPreviewLinks.rows[0].task_id, atomicPreviewTaskId);
assert.equal(atomicPreviewLinks.rows[0].payload_run_id, atomicPreviewRunId);
assert.equal(atomicPreviewLinks.rows[0].event_count, 1);
await db.query(`update public.integration_sync_runs set status='cancelled' where id=$1`, [atomicPreviewRunId]);
await db.query(`update public.business_agent_tasks set status='cancelled' where id=$1`, [atomicPreviewTaskId]);

const queuedTasks = await db.query(`
  insert into public.business_agent_tasks(agent_type,action,payload,status,priority,requested_by)
  values
    ('collections','send_collection_reminder','{}'::jsonb,'pending',100,$1),
    ('collections','sync_facto_receivables','{"mode":"dry_run","read_only":true}'::jsonb,'pending',75,$1)
  returning id,action
`, [adminId]);
const expectedFactoTaskId = queuedTasks.rows.find((row) => row.action === "sync_facto_receivables").id;
const claimedFactoTask = await db.query(`
  select * from public.claim_facto_receivables_sync_task('facto-test-worker',300)
`);
assert.equal(claimedFactoTask.rows.length, 1);
assert.equal(claimedFactoTask.rows[0].task.id, expectedFactoTaskId);
const untouchedCollectionsTask = await db.query(`
  select status from public.business_agent_tasks where action='send_collection_reminder'
`);
assert.equal(untouchedCollectionsTask.rows[0].status, "pending");

const syncRun = await db.query(`
  insert into public.accounting_facto_sync_runs(entity_id,from_date,to_date,status,requested_by)
  values ($1,'2026-01-01','2026-08-27','completed',$2)
  returning id
`, [entityId, adminId]);
assert.ok(syncRun.rows[0].id);
const syncRange = await db.query(`select to_char(from_date,'YYYY-MM-DD') from_date,to_char(to_date,'YYYY-MM-DD') to_date,status from public.accounting_facto_sync_runs where id=$1`, [syncRun.rows[0].id]);
assert.equal(syncRange.rows[0].from_date, "2026-01-01");
assert.equal(syncRange.rows[0].to_date, "2026-08-27");

const accounts = await db.query(`
  select id, code from public.accounting_accounts
  where entity_id=$1 and code in ('1.1.02','4.1.01') order by code
`, [entityId]);
assert.equal(accounts.rows.length, 2);
const bankId = accounts.rows.find((row) => row.code === "1.1.02").id;
const salesId = accounts.rows.find((row) => row.code === "4.1.01").id;

const sourceDocument = await db.query(`
  insert into public.accounting_source_documents(
    entity_id,source_type,source_key,document_type,folio,counterpart_name,issued_on,total_amount,total_clp
  ) values ($1,'FACTO','test:invoice:100','sales_invoice','100','Cliente prueba','2026-01-10',119000,119000)
  returning id
`, [entityId]);
const sourceDocumentId = sourceDocument.rows[0].id;
const receivable = await db.query(`
  insert into public.accounting_receivables(
    entity_id,source_document_id,customer_name,document_number,issued_on,original_amount,original_amount_clp
  ) values ($1,$2,'Cliente prueba','100','2026-01-10',119000,119000)
  returning id
`, [entityId, sourceDocumentId]);
const receivableId = receivable.rows[0].id;
const snapshotScopeDocuments = await db.query(`
  with sources as (
    insert into public.accounting_source_documents(
      entity_id,source_type,source_key,document_type,folio,counterpart_name,issued_on,total_amount,total_clp
    ) values
      ($1,'FACTO','test:invoice:scope-2026','sales_invoice','scope-2026','Cliente cerrado','2026-02-10',25000,25000),
      ($1,'FACTO','test:invoice:scope-2025','sales_invoice','scope-2025','Cliente histórico','2025-12-15',30000,30000)
    returning id,folio,counterpart_name,issued_on,total_clp
  )
  insert into public.accounting_receivables(
    entity_id,source_document_id,customer_name,document_number,issued_on,original_amount,original_amount_clp,status
  )
  select $1,id,counterpart_name,folio,issued_on,total_clp,total_clp,
    case when issued_on < date '2026-01-01' then 'written_off' else 'pending' end
  from sources
  returning id,document_number
`, [entityId]);
const scoped2026ReceivableId = snapshotScopeDocuments.rows.find((row) => row.document_number === "scope-2026").id;
const scoped2025ReceivableId = snapshotScopeDocuments.rows.find((row) => row.document_number === "scope-2025").id;
const outstandingSnapshotBatch = await db.query(`
  insert into public.accounting_import_batches(
    entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,summary,imported_by
  ) values ($1,'COLLECTIONS','facto_unpaid_documents','previewed','documento.xlsx','snapshot-hash',1,1,
    '{"portfolio_complete":true,"coverage_from":"2026-01-01","coverage_to":"2026-09-07"}'::jsonb,$2)
  returning id
`, [entityId, adminId]);
const scopedSnapshot = await db.query(`
  select public.accounting_apply_facto_outstanding_snapshot($1,$2,'2026-09-07',array[$3]::uuid[],'{}'::uuid[]) value
`, [entityId, outstandingSnapshotBatch.rows[0].id, receivableId]);
assert.equal(Number(scopedSnapshot.rows[0].value.receivables_closed), 1);
const scopedBalances = await db.query(`
  select id,reported_balance_clp,status from public.accounting_receivables where id in ($1,$2) order by id
`, [scoped2026ReceivableId, scoped2025ReceivableId]);
assert.equal(Number(scopedBalances.rows.find((row) => row.id === scoped2026ReceivableId).reported_balance_clp), 0);
assert.equal(scopedBalances.rows.find((row) => row.id === scoped2025ReceivableId).reported_balance_clp, null);
await db.query(`delete from public.accounting_receivables where id in ($1,$2)`, [scoped2026ReceivableId, scoped2025ReceivableId]);
await db.query(`delete from public.accounting_source_documents where source_key in ('test:invoice:scope-2026','test:invoice:scope-2025')`);
// The unpaid workbook updates supplier balances too, never bank payment evidence.
const payableScope = await db.query(`
  with sources as (
    insert into public.accounting_source_documents(entity_id,source_type,source_key,document_type,folio,counterpart_name,issued_on,total_amount,total_clp)
    values ($1,'FACTO','test:ap:open','purchase_invoice','AP-1','Proveedor A','2026-08-10',238000,238000),
      ($1,'FACTO','test:ap:closed','purchase_invoice','AP-2','Proveedor B','2026-08-11',50000,50000),
      ($1,'FACTO','test:ap:historic','purchase_invoice','AP-3','Proveedor C','2025-12-10',70000,70000)
    returning *
  )
  insert into public.accounting_payables(entity_id,source_document_id,supplier_name,document_number,issued_on,original_amount,original_amount_clp,paid_amount_clp,reported_paid_amount_clp,reported_balance_clp)
  select $1,id,counterpart_name,folio,issued_on,total_clp,total_clp,
    case when folio='AP-1' then 12000 else 0 end,
    case when folio='AP-1' then 38000 else null end,
    case when folio='AP-1' then 200000 else null end from sources returning id,document_number
`, [entityId]);
const openPayableId = payableScope.rows.find(row => row.document_number === 'AP-1').id;
const closedPayableId = payableScope.rows.find(row => row.document_number === 'AP-2').id;
const historicalPayableId = payableScope.rows.find(row => row.document_number === 'AP-3').id;
const missingPayablesSection = await db.query(`
  select public.accounting_apply_facto_outstanding_snapshot($1,$2,'2026-09-07',array[$3]::uuid[],'{}'::uuid[]) value
`, [entityId, outstandingSnapshotBatch.rows[0].id, receivableId]);
assert.equal(missingPayablesSection.rows[0].value.payables_closed, 0);
const supplierBatch = await db.query(`
  insert into public.accounting_import_batches(entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,summary,imported_by)
  values ($1,'COLLECTIONS','facto_unpaid_documents','previewed','suppliers.xlsx','supplier-hash',1,1,
    '{"portfolio_complete":true,"receivables_complete":false,"payables_complete":true,"payables_documents":1,"coverage_from":"2026-01-01","coverage_to":"2026-09-07"}'::jsonb,$2) returning id
`, [entityId, adminId]);
const appliedSupplierBatch = await db.query(`
  select public.accounting_apply_facto_outstanding_snapshot($1,$2,'2026-09-07','{}'::uuid[],array[$3]::uuid[]) value
`, [entityId, supplierBatch.rows[0].id, openPayableId]);
assert.equal(appliedSupplierBatch.rows[0].value.payables_closed, 1);
assert.equal(appliedSupplierBatch.rows[0].value.receivables_closed, 0);
const supplierBalances = (await db.query(`select id,paid_amount_clp,balance_clp,reported_balance_clp from public.accounting_payables where id=any($1::uuid[])`, [payableScope.rows.map(row => row.id)])).rows;
assert.equal(Number(supplierBalances.find(row => row.id === openPayableId).paid_amount_clp), 12000);
assert.equal(Number(supplierBalances.find(row => row.id === openPayableId).balance_clp), 226000);
assert.equal(Number(supplierBalances.find(row => row.id === closedPayableId).reported_balance_clp), 0);
assert.equal(supplierBalances.find(row => row.id === historicalPayableId).reported_balance_clp, null);
const payableDashboard = (await db.query(`select public.accounting_dashboard_summary($1,'2026-09-07') value`, [entityId])).rows[0].value;
assert.equal(Number(payableDashboard.payables), 270000);
assert.equal(Number(payableDashboard.payables_confirmed), 346000);
await db.query(`delete from public.accounting_payables where id=any($1::uuid[])`, [payableScope.rows.map(row => row.id)]);
await db.query(`delete from public.accounting_source_documents where source_key like 'test:ap:%'`);
const paymentBatch = await db.query(`
  insert into public.accounting_import_batches(
    entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,imported_by
  ) values ($1,'PAYMENTS','facto_cash','previewed','Movimiento de caja.xlsx','payment-hash',1,1,$2)
  returning id
`, [entityId, adminId]);
const paymentBatchId = paymentBatch.rows[0].id;
const paymentRow = await db.query(`
  insert into public.accounting_import_rows(batch_id,row_number,fingerprint,status,normalized_data)
  values ($1,2,'payment-fingerprint','imported','{"kind":"payment_event"}'::jsonb)
  returning id
`, [paymentBatchId]);
await db.query(`
  insert into public.accounting_payment_events(
    entity_id,source_document_id,receivable_id,import_batch_id,source_row_id,event_date,direction,
    amount_clp,signed_amount_clp,source_profile,fingerprint,matching_status
  ) values ($1,$2,$3,$4,$5,'2026-01-20','receipt',50000,50000,'facto_cash','payment-fingerprint','linked')
`, [entityId, sourceDocumentId, receivableId, paymentBatchId, paymentRow.rows[0].id]);
await assert.rejects(
  db.query(`
    insert into public.accounting_payment_events(
      entity_id,source_document_id,receivable_id,import_batch_id,source_row_id,event_date,direction,
      amount_clp,signed_amount_clp,source_profile,fingerprint
    ) values ($1,$2,$3,$4,$5,'2026-01-20','receipt',50000,50000,'facto_cash_scotiabank','payment-fingerprint')
  `, [entityId, sourceDocumentId, receivableId, paymentBatchId, paymentRow.rows[0].id]),
  /unique|duplicate/i,
);
await db.query(`
  update public.accounting_receivables
  set reported_paid_amount_clp=50000, reported_balance_clp=69000, reported_source_batch_id=$2
  where id=$1
`, [receivableId, paymentBatchId]);

const bancoEstado = await db.query(`
  insert into public.accounting_bank_accounts(
    entity_id,institution,account_name,account_number_masked,currency,ledger_account_id
  ) values ($1,'BancoEstado','Pendiente cartola Facto','Pendiente cartola Facto','CLP',$2)
  returning id
`, [entityId, bankId]);
const checkBatch = await db.query(`
  insert into public.accounting_import_batches(
    entity_id,source_type,import_profile,status,file_name,file_hash,row_count,new_count,imported_by
  ) values ($1,'CHECKS','facto_checks_banco_estado','imported','Listado_cheques.xlsx','check-hash',1,1,$2)
  returning id
`, [entityId, adminId]);
const checkRow = await db.query(`
  insert into public.accounting_import_rows(batch_id,row_number,fingerprint,status,normalized_data)
  values ($1,2,'check-fingerprint','imported','{"kind":"check"}'::jsonb)
  returning id
`, [checkBatch.rows[0].id]);
await db.query(`
  insert into public.accounting_checks(
    entity_id,receivable_id,customer_name,bank_name,check_number,amount_clp,received_on,due_on,
    import_batch_id,source_row_id,settlement_bank_account_id,source_status,metadata
  ) values ($1,$2,'Cliente prueba','Santander','12345',50000,'2026-01-20','2026-02-20',$3,$4,$5,'Inactivo',
    '{"expected_settlement_institution":"BancoEstado"}'::jsonb)
  returning id
`, [entityId, receivableId, checkBatch.rows[0].id, checkRow.rows[0].id, bancoEstado.rows[0].id]);
const expectedSettlement = await db.query(`
  select c.bank_name,b.institution,c.metadata->>'expected_settlement_institution' expected
  from public.accounting_checks c join public.accounting_bank_accounts b on b.id=c.settlement_bank_account_id
  where c.entity_id=$1
`, [entityId]);
assert.deepEqual(expectedSettlement.rows[0], { bank_name: "Santander", institution: "BancoEstado", expected: "BancoEstado" });

await db.query(`
  insert into public.accounting_checks(
    entity_id,customer_name,bank_name,check_number,amount_clp,received_on,due_on,
    source_business_key,facto_collected_on,source_status
  ) values
    ($1,'Cliente repetido','Santander','311',409360,'2026-03-01','2026-03-15','santander|311|2026-03-01|2026-03-15|111111111','2026-03-15','Inactivo'),
    ($1,'Cliente repetido','Santander','311',409360,'2026-04-01','2026-04-15','santander|311|2026-04-01|2026-04-15|111111111','2026-04-15','Inactivo')
`, [entityId]);
const repeatedChecks = await db.query(`select count(*)::int count from public.accounting_checks where entity_id=$1 and bank_name='Santander' and check_number='311'`, [entityId]);
assert.equal(repeatedChecks.rows[0].count, 2);
await assert.rejects(
  db.query(`
    insert into public.accounting_checks(
      entity_id,customer_name,bank_name,check_number,amount_clp,received_on,source_business_key
    ) values ($1,'Duplicado','Santander','311',409360,'2026-03-01','santander|311|2026-03-01|2026-03-15|111111111')
  `, [entityId]),
  /unique|duplicate/i,
);

const payload = {
  entity_id: entityId,
  entry_date: "2026-01-15",
  description: "Venta contable de prueba",
  reference: "TEST-001",
  currency: "CLP",
  exchange_rate: 1,
  status: "validated",
  lines: [
    { account_id: bankId, debit_clp: 119000, credit_clp: 0, description: "Ingreso banco" },
    { account_id: salesId, debit_clp: 0, credit_clp: 119000, description: "Venta" },
  ],
};

const created = await db.query(
  `select public.accounting_create_journal_entry($1::jsonb,$2::uuid) as id`,
  [JSON.stringify(payload), adminId],
);
const entryId = created.rows[0].id;
assert.ok(entryId);

await assert.rejects(
  db.query(
    `select public.accounting_create_journal_entry($1::jsonb,$2::uuid)`,
    [JSON.stringify({ ...payload, reference: "BAD", lines: [payload.lines[0], { ...payload.lines[1], credit_clp: 118999 }] }), adminId],
  ),
  /descuadrado/i,
);

await db.query(`select public.accounting_post_journal_entry($1::uuid)`, [entryId]);
const posted = await db.query(`select status from public.accounting_journal_entries where id=$1`, [entryId]);
assert.equal(posted.rows[0].status, "posted");

await assert.rejects(
  db.query(`update public.accounting_journal_entries set description='Alterado' where id=$1`, [entryId]),
  /inmutables/i,
);

const trial = await db.query(
  `select * from public.accounting_trial_balance($1::uuid,'2026-01-01','2026-01-31')`,
  [entityId],
);
assert.equal(Number(trial.rows.reduce((sum, row) => sum + Number(row.debits), 0)), 119000);
assert.equal(Number(trial.rows.reduce((sum, row) => sum + Number(row.credits), 0)), 119000);

const balance = await db.query(
  `select * from public.accounting_balance_eight_columns($1::uuid,'2026-01-01','2026-01-31')`,
  [entityId],
);
assert.ok(balance.rows.some((row) => row.code === "1.1.02"));
assert.ok(balance.rows.some((row) => row.code === "4.1.01"));

const income = await db.query(
  `select * from public.accounting_income_statement($1::uuid,'2026-01-01','2026-01-31')`,
  [entityId],
);
assert.equal(Number(income.rows.find((row) => row.code === "4.1.01").amount_clp), 119000);

const cashFlow = await db.query(
  `select * from public.accounting_cash_flow($1::uuid,'2026-01-01','2026-01-31')`,
  [entityId],
);
assert.equal(cashFlow.rows.length, 0);

const reversed = await db.query(
  `select public.accounting_reverse_journal_entry($1::uuid,'2026-01-20','Corrección controlada de prueba') as id`,
  [entryId],
);
assert.ok(reversed.rows[0].id);
const original = await db.query(`select status from public.accounting_journal_entries where id=$1`, [entryId]);
assert.equal(original.rows[0].status, "reversed");

const summary = await db.query(`select public.accounting_dashboard_summary($1::uuid,'2026-01-31') as value`, [entityId]);
assert.equal(summary.rows.length, 1);
assert.equal(Number(summary.rows[0].value.receivables), 69000);
assert.equal(Number(summary.rows[0].value.receivables_confirmed), 119000);
assert.equal(Number(summary.rows[0].value.payment_events_pending), 1);

const january = await db.query(`select id from public.accounting_periods where entity_id=$1 and starts_on='2026-01-01'`, [entityId]);
await db.query(`select public.accounting_close_period($1::uuid,'Cierre de prueba')`, [january.rows[0].id]);
await assert.rejects(
  db.query(
    `select public.accounting_create_journal_entry($1::jsonb,$2::uuid)`,
    [JSON.stringify({ ...payload, reference: "CLOSED" }), adminId],
  ),
  /período abierto/i,
);

await db.query(`
  update public.accounting_source_documents
  set external_id='facto-test-100', counterpart_tax_id='77.724.382-9'
  where id=$1
`, [sourceDocumentId]);
await db.query(`
  insert into public.integration_records(provider,resource,external_id,payload,payload_hash,observed_at)
  values ('facto','financial_snapshots','facto-financial-test',
    '{"net_sales":100000,"collections":{"mode":"unavailable"}}'::jsonb,
    'financial-before','2026-09-06T12:00:00Z')
`);
const journalCountBeforeFactoPreview = await db.query(`select count(*)::int count from public.accounting_journal_entries`);
const receivablesRun = await db.query(`
  insert into public.integration_sync_runs(
    provider,resource,status,entity_id,requested_by,from_date,to_date,source_as_of,coverage
  ) values ('facto','receivables','pending',$1,$2,'2026-01-01','2026-09-07','2026-09-07T12:00:00Z','{}'::jsonb)
  returning id
`, [entityId, adminId]);
const receivablesRunId = receivablesRun.rows[0].id;
const previewItem = {
  canonical_key: "facto:sale:facto-test-100",
  raw_payload_hash: "test-hash",
  validation_errors: [],
  evidence: {
    api: { verified: true, external_id: "facto-test-100" },
    browser: { verified: true, section: "Documentos impagos" },
    matching: { strategy: "external_id", candidates: 1 },
  },
  normalized: {
    external_id: "facto-test-100",
    document_type: "sales_invoice",
    folio: "100",
    customer_tax_id: "777243829",
    customer_name: "Cliente prueba",
    issued_on: "2026-01-10",
    due_on: "2026-02-10",
    currency: "CLP",
    exchange_rate: 1,
    net_amount: 100000,
    tax_amount: 19000,
    exempt_amount: 0,
    original_amount: 119000,
    original_amount_clp: 119000,
    outstanding_amount_clp: 50000,
    reported_paid_amount_clp: 69000,
    status: "Parcial",
    days_overdue: 209,
    partial_payments: [{ amount_clp: 69000, source: "facto_unpaid_grid", bank_confirmed: false }],
    api_verified: true,
    browser_verified: true,
    closure_evidence: false,
    observed_at: "2026-09-07T12:00:00.000Z",
    source_created_at: "2026-01-10T12:00:00.000Z",
  },
};
// The pending-balance scenario must remain in the future relative to PostgreSQL,
// whose CURRENT_DATE drives status calculation (not the fixture's observation date).
const futureDueOn = (await db.query("select (current_date + 30)::text due_on")).rows[0].due_on;
const newPreviewItem = {
  ...previewItem,
  canonical_key: "facto:sale:facto-new-200",
  normalized: {
    ...previewItem.normalized,
    external_id: "facto-new-200",
    folio: "200",
    customer_tax_id: "968927108",
    customer_name: "Cliente Facto nuevo",
    issued_on: "2026-08-27",
    due_on: futureDueOn,
    net_amount: 200000,
    tax_amount: 38000,
    original_amount: 238000,
    original_amount_clp: 238000,
    outstanding_amount_clp: 238000,
    reported_paid_amount_clp: 0,
    status: "Pendiente",
    days_overdue: 0,
    partial_payments: [],
    observed_at: "2026-09-07T12:00:00.000Z",
    source_created_at: "2026-08-27T12:00:00.000Z",
  },
};
const unknownClosedPreviewItem = {
  ...previewItem,
  canonical_key: "facto:sale:facto-unknown-closed-300",
  evidence: {
    api: { verified: true, external_id: "facto-unknown-closed-300" },
    browser: { verified: false, absent_from_complete_unpaid_portfolio: true },
    matching: { strategy: "complete_portfolio_absence", candidates: 1 },
  },
  normalized: {
    ...newPreviewItem.normalized,
    external_id: "facto-unknown-closed-300",
    folio: "300",
    outstanding_amount_clp: 0,
    reported_paid_amount_clp: 238000,
    status: "paid_or_absent_from_unpaid_portfolio",
    browser_verified: false,
    closure_evidence: true,
  },
};
const staged = await db.query(
  `select public.accounting_stage_facto_receivable_sync_items($1::uuid,$2::jsonb) value`,
  [receivablesRunId, JSON.stringify([previewItem, newPreviewItem, unknownClosedPreviewItem])],
);
assert.equal(Number(staged.rows[0].value.items), 3);
const stagedActions = await db.query(`select action,match_confidence from public.integration_sync_items where run_id=$1 order by action`, [receivablesRunId]);
assert.deepEqual(stagedActions.rows, [
  { action: "create", match_confidence: "exact" },
  { action: "unchanged", match_confidence: "exact" },
  { action: "update", match_confidence: "exact" },
]);

await db.query(`
  update public.integration_sync_runs
  set status='preview_ready', coverage='{"complete":true,"verified_zero":false}'::jsonb
  where id=$1
`, [receivablesRunId]);
const appliedPreview = await db.query(
  `select public.accounting_apply_facto_receivables_sync_run($1::uuid,$2::uuid,$3::uuid) value`,
  [receivablesRunId, adminId, "00000000-0000-4000-8000-000000000099"],
);
assert.equal(Number(appliedPreview.rows[0].value.updated), 1);
assert.equal(Number(appliedPreview.rows[0].value.created), 1);
assert.equal(Number(appliedPreview.rows[0].value.unchanged), 1);
assert.equal(appliedPreview.rows[0].value.snapshotPublished, true);
assert.equal(Number(appliedPreview.rows[0].value.bankMovementsCreated), 0);
assert.equal(Number(appliedPreview.rows[0].value.journalEntriesCreated), 0);
const publishedCollections = await db.query(`
  select payload->'collections' collections
  from public.integration_records
  where provider='facto' and resource='financial_snapshots' and external_id='facto-financial-test'
`);
assert.equal(publishedCollections.rows[0].collections.portfolio_complete, true);
assert.equal(Number(publishedCollections.rows[0].collections.observed_amount), 288000);
assert.equal(Number(publishedCollections.rows[0].collections.documents), 2);
assert.equal(publishedCollections.rows[0].collections.documents_detail.length, 2);
const preservedReceivable = await db.query(`
  select paid_amount_clp,reported_paid_amount_clp,reported_balance_clp,status
  from public.accounting_receivables where id=$1
`, [receivableId]);
assert.equal(Number(preservedReceivable.rows[0].paid_amount_clp), 0);
assert.equal(Number(preservedReceivable.rows[0].reported_paid_amount_clp), 69000);
assert.equal(Number(preservedReceivable.rows[0].reported_balance_clp), 50000);
assert.equal(preservedReceivable.rows[0].status, "overdue");
const createdFactoReceivable = await db.query(`
  select r.customer_name,r.document_number,r.original_amount_clp,r.reported_balance_clp,r.paid_amount_clp,r.status
  from public.accounting_receivables r
  join public.accounting_source_documents s on s.id=r.source_document_id
  where s.external_id='facto-new-200'
`);
assert.deepEqual(createdFactoReceivable.rows[0], {
  customer_name: "Cliente Facto nuevo",
  document_number: "200",
  original_amount_clp: "238000.0000",
  reported_balance_clp: "238000.0000",
  paid_amount_clp: "0.0000",
  status: "pending",
});
const unknownClosedReceivable = await db.query(`
  select count(*)::int count
  from public.accounting_receivables r
  join public.accounting_source_documents s on s.id=r.source_document_id
  where s.external_id='facto-unknown-closed-300'
`);
assert.equal(unknownClosedReceivable.rows[0].count, 0);
const journalCountAfterFactoPreview = await db.query(`select count(*)::int count from public.accounting_journal_entries`);
assert.equal(journalCountAfterFactoPreview.rows[0].count, journalCountBeforeFactoPreview.rows[0].count);
const preservedFactoEvidence = await db.query(`
  select count(*)::int count from public.integration_records
  where provider='facto' and resource='receivables' and external_id='facto:sale:facto-test-100'
`);
assert.equal(preservedFactoEvidence.rows[0].count, 1);
await assert.rejects(
  db.query(
    `select public.accounting_apply_facto_receivables_sync_run($1::uuid,$2::uuid,$3::uuid)`,
    [receivablesRunId, adminId, "00000000-0000-4000-8000-000000000100"],
  ),
  /no está lista para aplicar/i,
);

const incompleteRun = await db.query(`
  insert into public.integration_sync_runs(provider,resource,status,entity_id,requested_by,from_date,to_date,coverage)
  values ('facto','receivables','preview_ready',$1,$2,'2026-01-01','2026-09-07','{"complete":false}'::jsonb)
  returning id
`, [entityId, adminId]);
await assert.rejects(
  db.query(
    `select public.accounting_apply_facto_receivables_sync_run($1::uuid,$2::uuid,$3::uuid)`,
    [incompleteRun.rows[0].id, adminId, "00000000-0000-4000-8000-000000000101"],
  ),
  /no tiene cobertura completa/i,
);

const { testCheckReview } = await import("./test-check-review.mjs");
await testCheckReview(db, entityId, adminId, bancoEstado.rows[0].id);

console.log("Centro contable: migración, doble partida, inmutabilidad, reversa, balances y cierre verificados.");
