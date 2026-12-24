import type { Balance } from "./balance8";
import type { ReceivablesControl, ReceiptReview } from "../../supabase/functions/accounting-center/receivables-control";
import { getSupabaseFunctionUrl, isSupabaseConfigured, supabase } from "./supabase";
import { FinancialReadError, readFinancialSnapshot } from "./financialRead";
import type {
  AccountingBootstrap,
  AccountingFactoSyncResult,
  AccountingFactoReceivablesApplyResult,
  AccountingFactoReceivablesPreviewRequest,
  AccountingFactoReceivablesSyncDetail,
  AccountingFactoExcelPreview,
  AccountingFactoExcelProfile,
  AccountingFactoExcelResult,
  AccountingImportPreview,
  AccountingJournalDraft,
  AccountingExactReconciliationPreview,
  AccountingExactReconciliationRunResult,
  AccountingLedgerCoverage,
  AccountingLedgerPrepareResult,
  AccountingReport,
} from "../types/accounting";
import { normalizeAccountingReconciliationProposal } from "../modules/accounting/reconciliationCompatibility";
import type { AccountingLoan, LoanDraft, LoanPosting, LoanPreview } from "../types/loans";
import type { CustomerProfitabilityReport } from "../../supabase/functions/_shared/customer-profitability-contract";
import type { FactoPostingPreview } from "../../supabase/functions/_shared/facto-posting-contract";
import type { FactoCostReturnInput, FactoCostReturnPreview } from "../../supabase/functions/_shared/facto-cost-return-contract";
import type { MercadoPagoConnection, MercadoPagoReleaseReport, MercadoPagoReleaseReview, MercadoPagoImportResult } from "../../supabase/functions/_shared/mercado-pago-contract";

type RequestOptions = { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal };
import type { ManagementCostInput, ManagementCostReview, ManagementCostPreview } from "../../supabase/functions/_shared/management-cost-contract";

export const getManagementCostReviews = (entityId: string) => accountingRequest<{ reviews: ManagementCostReview[] }>(`management-cost-reviews?entityId=${encodeURIComponent(entityId)}`);
export const getManagementCostDraft = (entityId: string, sourceId: string) => accountingRequest<{ draft: ManagementCostInput }>(`management-cost-reviews?entityId=${encodeURIComponent(entityId)}&sourceId=${encodeURIComponent(sourceId)}`);
export const previewManagementCosts = (entityId: string, rows: ManagementCostInput[]) => accountingRequest<{ preview: ManagementCostPreview }>("management-cost-reviews", { method: "POST", body: { entityId, rows, preview: true } });
export const confirmManagementCosts = (entityId: string, rows: ManagementCostInput[], reviewKey: string) => accountingRequest<{ saved: number; ids: string[]; journalEntriesCreated: number; inventoryMovementsCreated: number; paymentsCreated: number }>("management-cost-reviews", { method: "POST", body: { entityId, rows, reviewKey, confirmed: true } });

export function getReceivablesControl(entityId: string, signal?: AbortSignal) {
  return accountingRequest<ReceivablesControl>(`receivables/control?entityId=${encodeURIComponent(entityId)}`, { signal });
}

export type CheckPostingInput = {
  entityId: string; checkId: string; batchId: string; evidence: string;
} & ({ kind: "receipt"; receivedOn: string } | {
  kind: "deposit"; transactionId: string; historical?: true; replacement?: boolean;
  partialDeposit?: { operation: string; remainder: number };
});

export type CheckPostingReview = {
  replacement?: boolean; residual?: number;
  kind: "receipt" | "deposit"; number: string; folio: string; date: string; amount: number;
  before: number | null; after: number | null; createAuxiliary: boolean;
  debit: string; credit: string; applied: boolean; reviewKey?: string; entryNumber?: number;
};

export function reviewCheck(input: CheckPostingInput, action: { preview: true } | { confirmed: true; reviewKey: string }) {
  return accountingRequest<CheckPostingReview>("checks/review", { method: "POST", body: { ...input, ...action } });
}

export type DepositGroup = {
  entityId: string; batchId: string; transactionId: string; checkIds: string[]; evidence: string;
  prior?: { checkId: string; manualId: string; advanceId: string };
};

export type DepositReview = {
  amount: number; date: string; applied: boolean; reviewKey?: string; entryNumber?: number;
  items: { id: string; number: string; folio: string; amount: number; received: string; instrument: string }[];
  prior: null | {
    snapshot: number; date: string; advance: number; advanceDate: string; received: string;
    amount: number; before: number; after: number; folio: string; number: string;
  };
};

export function reviewGroup(input: DepositGroup, action: { preview: true } | { confirmed: true; reviewKey: string }) {
  return accountingRequest<DepositReview>("checks/review-group", { method: "POST", body: { ...input, ...action } });
}

export type ReviewedReceipts = {
  reviewKey: string;
  applied: boolean;
  total: number;
  items: Array<{
    folio: string; date: string; bank: number; sale: number; amount: number; checks: number; balance: number;
    kind: "reasignar" | "mixto" | "ficha" | "apertura" | "parcial";
    previous: Array<{ folio: string; amount: number }>;
  }>;
  entries: Array<{ entry: number; folio: string; amount: number }>;
};

export function reviewedReceipts(entityId: string, batchId: string, action: { preview: true } | { confirmed: true; reviewKey: string }) {
  return accountingRequest<ReviewedReceipts>("reconciliation/reviewed-batch", {
    method: "POST", body: { entityId, batchId, ...action },
  });
}

export function reviewReceipt(entityId: string, reconciliationId: string) {
  return accountingRequest<{ preview: ReceiptReview & { debit: string; credit: string } }>("reconciliation/receipt-review", {
    method: "POST", body: { entityId, reconciliationId, preview: true },
  });
}

export function postReceipt(entityId: string, reconciliationId: string, reviewKey: string) {
  return accountingRequest<{ entryNumber: number; folio: string; amount: number }>("reconciliation/receipt-review", {
    method: "POST", body: { entityId, reconciliationId, reviewKey, confirmed: true },
  });
}

async function accountingRequest<T>(route: string, options: RequestOptions = {}): Promise<T> {
  if (!isSupabaseConfigured || !supabase) throw new Error("Conecta Supabase para usar Finanzas y Contabilidad.");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new FinancialReadError("Tu sesión expiró. Vuelve a iniciar sesión.", 401);
  let response: Response;
  try {
    response = await fetch(getSupabaseFunctionUrl("accounting-center", route), {
      method: options.method || "GET",
      cache: "no-store",
      signal: options.signal,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new FinancialReadError("No se pudo contactar el servicio financiero.", 0);
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new FinancialReadError(String(result.error || `El servicio respondió con error ${response.status}.`), response.status);
  return result as T;
}

export function getAccountingBootstrap() {
  return accountingRequest<AccountingBootstrap>("bootstrap");
}

// El resumen solo trae los 250 asientos más recientes por fecha contable.
export async function getPendingJournalEntries(entityId: string) {
  if (!supabase) throw new Error("Conecta Supabase para consultar los pendientes.");
  const entries: AccountingBootstrap["entries"] = [];
  const pageSize = 200;
  let before: number | undefined;
  for (;;) {
    let query = supabase.from("accounting_journal_entries")
      .select("id,entry_number,entry_date,period_id,description,reference,source_type,status,currency,exchange_rate,created_at")
      .eq("entity_id", entityId)
      .in("status", ["draft", "suggested", "pending_review", "validated"])
      .order("entry_number", { ascending: false }).limit(pageSize);
    if (before !== undefined) query = query.lt("entry_number", before);
    const { data, error } = await query;
    if (error) throw new Error("No se pudieron consultar los pendientes del libro.");
    entries.push(...data);
    if (data.length < pageSize) return entries;
    before = data[data.length - 1].entry_number;
  }
}

export function getStoreSalesReview(entityId: string, signal: AbortSignal) {
  return accountingRequest<import("../../supabase/functions/_shared/store-sales-review").StoreSalesReview>(
    `mercado-pago/store-sales?entityId=${encodeURIComponent(entityId)}`, { signal });
}

export function verifyMercadoPagoConnection(entityId: string, signal?: AbortSignal) {
  return accountingRequest<MercadoPagoConnection>(`mercado-pago/connection?entityId=${encodeURIComponent(entityId)}`, { signal });
}

export function getMercadoPagoReports(entityId: string, signal?: AbortSignal) {
  return accountingRequest<{ reports: MercadoPagoReleaseReport[]; checkedAt: string; includesWithdrawals: true }>(`mercado-pago/reports?entityId=${encodeURIComponent(entityId)}`, { signal });
}
export function reviewMercadoPagoReport(entityId: string, reportId: string, signal?: AbortSignal) {
  return accountingRequest<MercadoPagoReleaseReview>("mercado-pago/reports/review", { method: "POST", body: { entityId, reportId }, signal });
}
export function applyMercadoPagoReport(entityId: string, reportId: string, reviewKey: string, signal?: AbortSignal) {
  return accountingRequest<MercadoPagoImportResult>("mercado-pago/reports/apply", { method: "POST", body: { entityId, reportId, reviewKey, confirmed: true }, signal });
}

export interface ForeignDocumentaryReviewInput {
  entityId: string; operationId: string; documentIds: string[]; reason: string;
}
export interface ForeignDocumentaryReviewPreview {
  operation: { id: string; reference: string; title: string; updatedAt: string };
  documents: Array<{ id: string; folio: string; issuedOn: string; counterpart: string; netClp: number; updatedAt: string }>;
  netClp: number; reviewKey: string;
}
export function getForeignReviewOperations() {
  return accountingRequest<{ operations: Array<{ id: string; reference: string; title: string }> }>("facto/foreign-review-options");
}
export function previewForeignDocumentaryReview(input: ForeignDocumentaryReviewInput) {
  return accountingRequest<{ preview: ForeignDocumentaryReviewPreview }>("facto/foreign-documentary-review", { method: "POST", body: { ...input, preview: true } });
}
export function confirmForeignDocumentaryReview(input: ForeignDocumentaryReviewInput, reviewKey: string) {
  return accountingRequest<{ reviewed: number; netClp: number; operationId: string; journalEntriesCreated: number; payablesCreated: number; inventoryMovementsCreated: number }>(
    "facto/foreign-documentary-review", { method: "POST", body: { ...input, reviewKey, confirmed: true, factoAccountedConfirmed: true } });
}

export function importVerifiedFactoCost(input: { entityId: string; sourceDocumentId: string; amountClp: number; evidence: string; originalCostOnlyConfirmed?: boolean }) {
  return accountingRequest<{ entryId: string; amountClp: number; status: string; existing: boolean }>("facto/cost-entry", { method: "POST", body: input });
}

export function reviewFactoCostReturn(input: FactoCostReturnInput) {
  return accountingRequest<{ preview: FactoCostReturnPreview }>("facto/cost-return-review", { method: "POST", body: { ...input, preview: true } });
}

export function confirmFactoCostReturn(input: FactoCostReturnInput, reviewKey: string) {
  return accountingRequest<{ entryId: string; amountClp: number; status: string; existing: boolean }>("facto/cost-return-review", {
    method: "POST", body: { ...input, reviewKey, confirmed: true },
  });
}

export function previewFactoPosting(entityId: string, sourceDocumentId: string) {
  return accountingRequest<{ preview: FactoPostingPreview; bankBalanceAdjustments: number }>("ledger/facto-document-review", {
    method: "POST", body: { entityId, documentIds: [sourceDocumentId], preview: true },
  });
}

export function confirmFactoPosting(entityId: string, preview: FactoPostingPreview) {
  return accountingRequest<{ documents: Array<{ id: string; folio: string }>; bankBalanceAdjustments: number }>("ledger/facto-document-review", {
    method: "POST", body: { entityId, documentIds: [preview.id], reviewKey: preview.reviewKey, confirmed: true },
  });
}

export function getAccountingLoans(entityId: string) {
  return accountingRequest<{ loans: AccountingLoan[] }>(`loans?entityId=${encodeURIComponent(entityId)}`);
}
export function saveAccountingLoan(input: LoanDraft) {
  return accountingRequest<{ id: string }>("loans/save", { method: "POST", body: input });
}
export function previewAccountingLoan(input: LoanPosting) {
  return accountingRequest<LoanPreview>("loans/preview", { method: "POST", body: input });
}
export function postAccountingLoan(input: LoanPosting) {
  return accountingRequest<LoanPreview>("loans/post", { method: "POST", body: input });
}

export function getAccountingOverview(signal?: AbortSignal) {
  return readFinancialSnapshot(async attemptSignal => {
    const result = await accountingRequest<Pick<AccountingBootstrap, "summary" | "dashboard" | "bankReality" | "factoFreshness"> & {entity?: {id: string}}>("summary", { signal: attemptSignal });
    if (!result?.summary || !result?.dashboard || typeof result.summary.as_of !== "string") {
      throw new FinancialReadError("El resumen financiero recibido no es válido.", 502);
    }
    return result;
  }, signal);
}

export function getCustomerProfitability(from: string, to: string, signal?: AbortSignal, query = "", offset = 0, cohort = "all") {
  const params = new URLSearchParams({ from, to, limit: "20", offset: String(offset), cohort });
  if (query.trim()) params.set("query", query.trim());
  return accountingRequest<CustomerProfitabilityReport>(`customer-profitability?${params}`, { signal });
}

export function syncAccountingFacto(input: { fromDate: string; toDate: string }) {
  return accountingRequest<AccountingFactoSyncResult>("facto/sync", { method: "POST", body: { ...input, triggerType: "manual" } });
}

export function requestAccountingFactoReceivablesPreview(input: { fromDate: string; toDate: string; triggerType?: "manual" | "copilot" | "development" }) {
  return accountingRequest<AccountingFactoReceivablesPreviewRequest>("facto-receivables/preview", { method: "POST", body: input });
}

export function getAccountingFactoReceivablesSyncRun(runId: string) {
  return accountingRequest<AccountingFactoReceivablesSyncDetail>(`facto-receivables/runs/${encodeURIComponent(runId)}`);
}

export function applyAccountingFactoReceivablesPreview(runId: string) {
  return accountingRequest<AccountingFactoReceivablesApplyResult>("facto-receivables/apply", { method: "POST", body: { runId } });
}

export function previewAccountingFactoExcel(input: {
  entityId: string;
  profile: AccountingFactoExcelProfile;
  storagePath: string;
  fileName: string;
  fromDate?: string;
  toDate?: string;
  completeReport?: boolean;
}) {
  return accountingRequest<AccountingFactoExcelPreview>("facto-excel/preview", { method: "POST", body: input });
}

export function confirmAccountingFactoExcel(batchId: string) {
  return accountingRequest<AccountingFactoExcelResult>("facto-excel/confirm", { method: "POST", body: { batchId } });
}

export function getAccountingFactoExcelPreview(batchId: string) {
  return accountingRequest<AccountingFactoExcelPreview>(`facto-excel/previews/${encodeURIComponent(batchId)}`);
}

export async function downloadAccountingEvidence(storagePath: string, fileName: string) {
  if (!isSupabaseConfigured || !supabase) throw new Error("Conecta Supabase para descargar respaldos.");
  const { data, error } = await supabase.storage.from("accounting-evidence").download(storagePath);
  if (error || !data) throw new Error(`No se pudo descargar el respaldo: ${error?.message || "archivo no disponible"}`);
  downloadBlob(data, fileName);
}

export function syncAccountingForeignTrade() {
  return accountingRequest<{ operations: number; costs: number; inconsistent: number; posted: number; policy: string }>("foreign-trade/sync", {
    method: "POST",
    body: {},
  });
}

export function createAccountingAccount(input: {
  entityId: string;
  code: string;
  name: string;
  parentId?: string;
  accountType: "asset" | "liability" | "equity" | "income" | "cost" | "expense" | "result";
  classification: string;
  currency?: string;
  allowsPosting: boolean;
}) {
  return accountingRequest<{ id: string }>("accounts/create", { method: "POST", body: input });
}

export async function uploadAccountingEvidence(entityId: string, file: File) {
  if (!isSupabaseConfigured || !supabase) throw new Error("Conecta Supabase para cargar archivos.");
  const safeName = file.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-160);
  const path = `${entityId}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${safeName}`;
  const { error } = await supabase.storage.from("accounting-evidence").upload(path, file, {
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });
  if (error) throw new Error(`No se pudo guardar la evidencia: ${error.message}`);
  return path;
}

export function previewAccountingImport(input: { entityId: string; profile: "auto" | "scotiabank" | "banco_estado" | "mercado_pago"; storagePath: string; fileName: string }) {
  return accountingRequest<AccountingImportPreview>("imports/preview", { method: "POST", body: input });
}

export function confirmAccountingImport(batchId: string, exchangeRate?: number) {
  return accountingRequest<{
    imported: number;
    duplicates: number;
    existing?: boolean;
    posting?: { bankEntries: number; payrollEntries: number; balanceAdjustments: number; errors: Array<{ transactionId: string; error: string }> };
    automaticReconciliation?: AccountingExactReconciliationRunResult;
  }>("imports/confirm", { method: "POST", body: { batchId, exchangeRate, autoReconcileExact: true } });
}

export function confirmAccountingBankBalance(input: {
  entityId: string;
  bankAccountId: string;
  asOfDate: string;
  balance: number;
  exchangeRate?: number;
  sourceReference?: string;
  notes?: string;
}) {
  return accountingRequest<{ snapshot: { id: string } }>("bank-balances/confirm", { method: "POST", body: input });
}

export async function proposeAccountingReconciliation(transactionId: string) {
  const result = await accountingRequest<unknown>("reconciliation/propose", {
    method: "POST",
    body: { transactionId },
  });
  return normalizeAccountingReconciliationProposal(result);
}

export function confirmAccountingReconciliation(input: { transactionId: string; links: Array<{ targetType: string; targetId: string; amount: number }>; note?: string }) {
  return accountingRequest<{ matched: number; allocated: number; remaining: number }>("reconciliation/confirm", { method: "POST", body: input });
}

export function classifyAccountingPayrollTransaction(input: { transactionId: string; employeeKey: "sisla" | "marco"; note?: string }) {
  return accountingRequest<{
    transactionId: string;
    employee: { key: "sisla" | "marco"; name: string; taxId: string };
    amountClp: number;
    payrollPayableClp: number;
    payrollExpenseClp: number;
    entryId: string;
  }>("reconciliation/payroll", { method: "POST", body: input });
}

export function previewExactAccountingReconciliations(input: { entityId: string; from: string; to: string }) {
  return accountingRequest<AccountingExactReconciliationPreview>("reconciliation/exact-preview", { method: "POST", body: input });
}

export function confirmExactAccountingReconciliations(input: AccountingExactReconciliationPreview) {
  return accountingRequest<{ confirmed: number; skipped: number; errors: Array<{ transactionId: string; error: string }> }>("reconciliation/exact-confirm", {
    method: "POST",
    body: { entityId: input.entityId, matches: input.matches },
  });
}

export function runExactAccountingReconciliations(input: { entityId: string; from: string; to: string }) {
  return accountingRequest<AccountingExactReconciliationRunResult>("reconciliation/exact-run", {
    method: "POST",
    body: input,
  });
}

export function getAccountingLedgerCoverage(input: { entityId: string; from: string; to: string }) {
  return accountingRequest<AccountingLedgerCoverage>("ledger/coverage", { method: "POST", body: input });
}

export function prepareAccountingLedger(input: { entityId: string; from: string; to: string; batchSize?: number }) {
  return accountingRequest<AccountingLedgerPrepareResult>("ledger/prepare", { method: "POST", body: input });
}

export function createAccountingCheck(input: {
  entityId: string;
  receivableId?: string;
  customerName: string;
  bankName: string;
  checkNumber: string;
  amountClp: number;
  receivedOn: string;
  dueOn?: string;
  notes?: string;
}) {
  return accountingRequest<{ id: string }>("checks/create", { method: "POST", body: input });
}

export function createAccountingEntry(input: AccountingJournalDraft) {
  return accountingRequest<{ id: string }>("entries/create", { method: "POST", body: input });
}

export function postAccountingEntry(entryId: string) {
  return accountingRequest<{ id: string }>("entries/post", { method: "POST", body: { entryId } });
}

export function reverseAccountingEntry(entryId: string, date: string, reason: string) {
  return accountingRequest<{ id: string }>("entries/reverse", { method: "POST", body: { entryId, date, reason } });
}

export function closeAccountingPeriod(periodId: string, note: string) {
  return accountingRequest<{ id: string }>("periods/close", { method: "POST", body: { periodId, note } });
}

export function refreshAccountingControls(entityId: string) {
  return accountingRequest<{ count: number }>("controls/refresh", { method: "POST", body: { entityId } });
}

export function getAccountingReport(input: { entityId: string; kind: AccountingReport["kind"]; from: string; to: string; accountId?: string }) {
  const params = new URLSearchParams({ entityId: input.entityId, kind: input.kind, from: input.from, to: input.to });
  if (input.accountId) params.set("accountId", input.accountId);
  return accountingRequest<AccountingReport>(`reports?${params.toString()}`);
}

export async function exportAccountingExcel(report: AccountingReport, title: string, balance?: Balance) {
  if (report.kind === "balance8") {
    if (!balance) throw new Error("Vuelva a generar el balance para exportar.");
    const { balanceWorkbook } = await import("./balance8Excel");
    const buffer = await balanceWorkbook(balance).xlsx.writeBuffer();
    downloadBlob(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), balance.fileName + ".xlsx");
    return;
  }
  const ExcelJS = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Climactiva CRM";
  const sheet = workbook.addWorksheet("Informe");
  const keys = Object.keys(report.rows[0] || {});
  sheet.addRow([title]);
  sheet.mergeCells(1, 1, 1, Math.max(keys.length, 1));
  sheet.getRow(1).font = { bold: true, size: 16, color: { argb: "FF0B6670" } };
  sheet.addRow(keys.map(humanizeKey));
  sheet.getRow(2).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B6670" } };
  report.rows.forEach((row) => sheet.addRow(keys.map((key) => row[key] ?? "")));
  sheet.columns.forEach((column) => { column.width = 18; });
  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${slug(title)}.xlsx`);
}

export async function exportAccountingPdf(report: AccountingReport, title: string, balance?: Balance) {
  if (report.kind === "balance8") {
    if (!balance) throw new Error("Vuelva a generar el balance para exportar.");
    const { balancePdf } = await import("./balance8Pdf");
    balancePdf(balance).save(balance.fileName + ".pdf");
    return;
  }
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const keys = Object.keys(report.rows[0] || {});
  pdf.setFontSize(16);
  pdf.setTextColor(11, 102, 112);
  pdf.text(title, 14, 16);
  const pageWidth = pdf.internal.pageSize.getWidth();
  let y = 25;
  pdf.setFontSize(7);
  pdf.setTextColor(40, 55, 60);
  const cellWidth = Math.max((pageWidth - 28) / Math.max(keys.length, 1), 18);
  keys.forEach((key, index) => pdf.text(humanizeKey(key).slice(0, 18), 14 + index * cellWidth, y));
  y += 5;
  for (const row of report.rows) {
    if (y > pdf.internal.pageSize.getHeight() - 12) { pdf.addPage(); y = 14; }
    keys.forEach((key, index) => pdf.text(String(row[key] ?? "").slice(0, 22), 14 + index * cellWidth, y));
    y += 4.5;
  }
  pdf.save(`${slug(title)}.pdf`);
}


function humanizeKey(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function slug(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
