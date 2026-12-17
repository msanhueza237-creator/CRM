export type AccountingRole = "administrador" | "finanzas" | "vendedor" | "visualizador";
export type AccountingView = "dashboard" | "detail" | "accounts" | "ledger" | "facto" | "banks" | "reconcile" | "receivables" | "payables" | "checks" | "loans" | "periods" | "reports" | "controls" | "cost-review" | "vat";

export interface AccountingEntity {
  id: string;
  legal_name: string;
  tax_id: string;
  functional_currency: string;
  active: boolean;
}

export interface AccountingAccount {
  id: string;
  entity_id: string;
  code: string;
  name: string;
  parent_id: string | null;
  level: number;
  account_type: "asset" | "liability" | "equity" | "income" | "cost" | "expense" | "result";
  normal_balance: "debit" | "credit";
  classification: string;
  currency: string | null;
  allows_posting: boolean;
  active: boolean;
}

export interface AccountingPeriod {
  id: string;
  entity_id: string;
  fiscal_year: number;
  period_number: number;
  starts_on: string;
  ends_on: string;
  status: "open" | "review" | "closed";
  closed_at: string | null;
  close_note: string | null;
}

export interface AccountingSourceDocument {
  id: string;
  source_type: string;
  source_key: string;
  reference_label?: string;
  journal_entry_id?: string | null;
  document_type: string;
  folio: string | null;
  counterpart_tax_id: string | null;
  counterpart_name: string | null;
  issued_on: string | null;
  due_on: string | null;
  currency: string;
  total_amount: number;
  total_clp: number;
  status: string;
  data_quality: string;
  updated_at: string;
  foreign_trade_operation_id?: string | null;
  documentary_review?: { status: string; facto_accounting?: string; reviewed_at?: string; reason?: string; operation_reference?: string; proforma?: string } | null;
}

export interface AccountingJournalEntry {
  id: string;
  entry_number: number;
  period_id: string;
  entry_date: string;
  description: string;
  reference: string | null;
  source_type: string;
  status: "draft" | "suggested" | "pending_review" | "validated" | "posted" | "reversed" | "voided";
  currency: string;
  exchange_rate: number;
  created_at: string;
}

export interface AccountingBankAccount {
  id: string;
  institution: string;
  account_name: string;
  account_number_masked: string;
  currency: string;
  ledger_account_id: string;
  active: boolean;
}

export interface AccountingBankBalanceSnapshot {
  id: string;
  bank_account_id: string;
  as_of_date: string;
  balance: number;
  currency: string;
  exchange_rate: number;
  balance_clp: number;
  source_type: string;
  source_reference: string;
  status: string;
  notes: string | null;
  created_at: string;
}

export interface AccountingBankRealityAccount {
  key: string;
  bankAccountId: string;
  ledgerAccountId: string;
  institution: string;
  accountName: string;
  accountNumberMasked: string;
  currency: string;
  exchangeRate?: number | null;
  balanceWarning?: string | null;
  ledgerBalanceClp: number;
  statementBalance: number | null;
  statementBalanceClp: number | null;
  statementDate: string | null;
  statementFileName: string | null;
  statementStoragePath: string | null;
  verifiedBalance: number | null;
  verifiedBalanceClp: number;
  verifiedAt: string | null;
  verifiedSource: string;
  basis: "verified" | "statement" | "ledger";
  differenceClp: number;
  notes: string;
}

export interface AccountingBankReality {
  asOf: string | null;
  basis: "verified_control" | "statements" | "ledger";
  availableClp: number;
  availableUsdClp: number;
  ledgerClp: number;
  varianceClp: number;
  accounts: AccountingBankRealityAccount[];
}

export interface AccountingBankTransaction {
  id: string;
  bank_account_id: string;
  transaction_date: string;
  value_date: string | null;
  description: string;
  reference: string | null;
  operation_number: string | null;
  debit: number;
  credit: number;
  amount: number;
  balance: number | null;
  currency: string;
  exchange_rate: number;
  amount_clp: number;
  reconciliation_status: "unmatched" | "proposed" | "partial" | "matched" | "ignored";
  metadata: Record<string, unknown>;
}

export interface AccountingReceivable {
  id: string;
  customer_name: string;
  customer_tax_id: string | null;
  document_number: string;
  issued_on: string;
  due_on: string | null;
  original_amount_clp: number;
  paid_amount_clp: number;
  balance_clp: number;
  reported_paid_amount_clp: number | null;
  reported_balance_clp: number | null;
  reported_at: string | null;
  reported_source_batch_id: string | null;
  status: string;
  currency: string;
}

export interface AccountingPayable {
  id: string;
  supplier_name: string;
  supplier_tax_id: string | null;
  document_number: string;
  issued_on: string;
  due_on: string | null;
  original_amount_clp: number;
  paid_amount_clp: number;
  balance_clp: number;
  reported_paid_amount_clp: number | null;
  reported_balance_clp: number | null;
  reported_at: string | null;
  reported_source_batch_id: string | null;
  status: string;
  currency: string;
}

export interface AccountingCheck {
  facto_collected_on?: string | null;
  receivable_id?: string | null;
  bank_evidence_status?: string;
  receipts?: { amount_clp: number; status: string; allocated_on: string; entry: { entry_number: number; status: string } | null }[];
  id: string;
  customer_name: string;
  bank_name: string;
  check_number: string;
  amount_clp: number;
  received_on: string;
  due_on: string;
  deposited_on: string | null;
  status: string;
  settlement_bank_account_id: string | null;
  source_status: string | null;
  import_batch_id: string | null;
  metadata: Record<string, unknown>;
}

export interface AccountingPaymentEvent {
  id: string;
  source_document_id: string | null;
  receivable_id: string | null;
  payable_id: string | null;
  import_batch_id: string;
  expected_bank_account_id: string | null;
  event_date: string;
  event_time: string | null;
  direction: "receipt" | "payment" | "adjustment";
  document_type: string | null;
  document_number: string | null;
  payment_method: string | null;
  responsible: string | null;
  amount_clp: number;
  signed_amount_clp: number;
  source_profile: string;
  matching_status: "unmatched" | "linked" | "suggested" | "reconciled" | "ignored";
  metadata: Record<string, unknown>;
}

export interface AccountingControlFinding {
  id: string;
  control_code: string;
  severity: "error" | "review" | "ok";
  title: string;
  detail: string | null;
  entity_type: string | null;
  entity_reference: string | null;
  amount_clp: number | null;
  detected_at: string;
  status: string;
}

export interface AccountingImportBatch {
  id: string;
  source_type: string;
  import_profile: string;
  file_name: string;
  storage_path: string | null;
  status: string;
  row_count: number;
  new_count: number;
  duplicate_count: number;
  error_count: number;
  created_at: string;
  summary: Record<string, unknown>;
}

export interface AccountingFactoSyncRun {
  id: string;
  updated_at?: string | null;
  heartbeat_at?: string | null;
  lease_expires_at?: string | null;
  from_date: string;
  to_date: string;
  status: "running" | "completed" | "partial" | "failed" | "cancelled";
  source_records: number;
  in_range_records: number;
  inserted_records: number;
  updated_records: number;
  skipped_records: number;
  inconsistent_records: number;
  receivables: number;
  payables: number;
  source_observed_from: string | null;
  source_observed_to: string | null;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface AccountingFactoSyncResult {
  runId: string;
  status: AccountingFactoSyncRun["status"];
  fromDate: string;
  toDate: string;
  read: number;
  accepted: number;
  inserted: number;
  updated: number;
  skipped: number;
  inconsistent: number;
  receivables: number;
  payables: number;
  controls: number;
  backups: number;
  reportedBalances: number;
}

export type AccountingFactoReceivablesSyncStatus =
  | "pending"
  | "running"
  | "preview_ready"
  | "applying"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled";

export type AccountingFactoReceivablesSyncAction =
  | "create"
  | "update"
  | "close"
  | "unchanged"
  | "ambiguous"
  | "invalid";

export interface AccountingFactoReceivablesSyncRun {
  id: string;
  task_id: string | null;
  status: AccountingFactoReceivablesSyncStatus;
  trigger_type: "manual" | "copilot" | "development" | string;
  sync_method: string;
  run_mode: "dry_run" | "apply" | string;
  from_date: string;
  to_date: string;
  source_as_of: string | null;
  read_count: number;
  written_count: number;
  summary: Record<string, unknown>;
  coverage: Record<string, unknown>;
  error_code: string | null;
  error_message: string | null;
  duration_ms: number | null;
  approved_at: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

export interface AccountingFactoReceivablesSyncItem {
  id: string;
  run_id: string;
  external_id: string | null;
  canonical_key: string;
  action: AccountingFactoReceivablesSyncAction;
  match_confidence: "exact" | "high" | "possible" | "none";
  matched_source_document_id: string | null;
  matched_receivable_id: string | null;
  previous_payload: Record<string, unknown>;
  normalized_payload: Record<string, unknown>;
  validation_errors: string[];
  evidence: Record<string, unknown>;
  observed_at: string;
  applied_at: string | null;
}

export interface AccountingFactoReceivablesSyncEvent {
  id: string;
  level: "debug" | "info" | "warning" | "error";
  stage: string;
  message: string;
  metrics: Record<string, unknown>;
  created_at: string;
}

export interface AccountingFactoReceivablesSyncDetail {
  run: AccountingFactoReceivablesSyncRun;
  items: AccountingFactoReceivablesSyncItem[];
  events: AccountingFactoReceivablesSyncEvent[];
}

export interface AccountingFactoReceivablesPreviewRequest {
  runId: string;
  taskId: string;
  status: "pending";
  mode: "dry_run";
  fromDate: string;
  toDate: string;
}

export interface AccountingFactoReceivablesApplyResult {
  runId: string;
  created: number;
  updated: number;
  closed: number;
  unchanged: number;
  bankMovementsCreated: 0;
  journalEntriesCreated: 0;
}

export interface AccountingFactoFreshness {
  connectionStatus: string;
  /** Optional while an older backend is still deployed. Missing state is unknown. */
  state?: string;
  lastAttemptAt?: string | null;
  lastAttemptStatus?: string | null;
  integrationUpdatedAt: string | null;
  accountingSyncedAt: string | null;
  stale: boolean;
}

export interface AccountingFactoReceivablesSnapshot {
  authoritative: boolean;
  detailsVerified: boolean;
  portfolioComplete: boolean;
  canCloseMissing: boolean;
  asOf: string | null;
  mode: string;
  amountClp: number;
  overdueClp: number;
  documentCount: number;
}

export interface AccountingSummary {
  as_of: string;
  bank_clp: number;
  bank_usd_clp: number;
  receivables: number;
  receivables_confirmed: number;
  receivables_overdue: number;
  payables: number;
  payables_confirmed: number;
  payables_overdue: number;
  checks_portfolio: number | null;
  checks_portfolio_basis?: "facto_applied_report" | "requires_review" | "crm_records";
  payment_events_pending: number;
  unmatched_bank: number;
  open_controls: number;
  pending_entries: number;
  provisional: boolean;
  bank_balance_basis?: string;
  receivables_data_quality?: "verified_full_snapshot" | "operational" | "invalid_partial_snapshot";
  receivables_suppressed?: boolean;
  receivables_snapshot_rows?: number;
}

export interface AccountingDashboardTotals {
  managementScenario?: import("../../supabase/functions/_shared/management-cost-contract").ManagementCostScenario;
  sales: number;
  salesLedger?: number;
  salesPending?: number;
  salesPendingDocuments?: number;
  salesIssued?: number;
  salesIssuedDocuments?: number;
  salesIssuedCreditNotes?: number;
  salesPeriodNet?: number;
  salesPriorCreditAdjustments?: number;
  salesOtherAdjustments?: number;
  salesCostMissingDocuments?: number;
  creditNoteCostPending?: number;
  costCreditNotes?: number;
  salesCreditPriorInvoices?: number;
  salesCreditPriorInvoiceDocuments?: number;
  purchasesDomestic?: number;
  // Merchandise only; landed costs invoiced domestically are already in purchasesDomestic.
  purchasesInternational?: number;
  // Separate pending evidence, excluded from purchasesNet and financial results.
  purchasesInternationalPending?: number;
  purchasesInternationalPendingDocuments?: number;
  purchasesNet?: number;
  // Informational magnitudes, already deducted from sales and purchasesNet respectively.
  salesCreditNotes?: number;
  purchaseCreditNotes?: number;
  costs: number;
  expenses: number;
  otherResults: number;
  grossProfit: number;
  operatingProfit: number;
  grossMargin: number | null;
  operatingMargin: number | null;
}

export interface AccountingDashboardMonth extends AccountingDashboardTotals {
  period: string;
  label: string;
  from: string;
  to: string;
}

export interface AccountingDashboardAnalytics {
  salesComparison?: AccountingSalesComparison;
  creditCostReview?: Array<{ id: string; folio: string; issuedOn: string; recognizedOn: string; counterpart: string; netClp: number;
    invoiceId: string | null; invoiceFolio: string | null; invoiceIssuedOn: string | null; kind: "cancellation" | "partial" | "text" | "unresolved";
    originalCost: number | null; reversedCost: number | null; pending: boolean; detail: string;
    reversals: Array<{ id: string; date: string; amount: number }> }>;
  detail?: {
    ledgerAvailable: boolean;
    sales: Array<{ id: string; folio: string; issuedOn: string; recognizedOn: string; netClp: number; posted: boolean; creditNote: boolean; exactCost: boolean; counterpart: string; costCancellation?: { noteId: string; noteFolio: string; effectiveOn: string } }>;
    ledger: Array<{ id: string; sourceId: string; issuedOn: string; date: string; entryNumber: string; description: string; status: string; accountType: string; accountCode: string; accountName: string; debit: number; credit: number }>;
  };
  available: boolean;
  basis: "ledger" | "mixed" | "documentary" | "unavailable";
  warnings: string[];
  ledgerLines: number;
  year: number;
  from: string;
  to: string;
  monthly: AccountingDashboardMonth[];
  latestSales?: Array<{ id: string; folio: string; issuedOn: string; netClp: number; posted: boolean }>;
  salesAdjustments?: Array<{ id: string; folio: string; issuedOn: string; recognizedOn: string; netClp: number }>;
  purchaseDocuments?: Array<{
    id: string;
    folio: string;
    issuedOn: string;
    netClp: number;
    kind: "domestic" | "international";
    counterpart: string;
    sourceType?: string;
  }>;
  pendingInternationalPurchaseDocuments?: Array<{
    id: string; folio: string; issuedOn: string; netClp: number; counterpart: string;
  }>;
  current: AccountingDashboardTotals;
  previousYear: AccountingDashboardTotals;
  expenseBreakdown: {
    salaries: number;
    pensionContributions: number;
    employerContributions: number;
    laborTotal: number;
    legalFees: number;
    otherOperatingExpenses: number;
    total: number;
  };
  comparison: {
    sales: number | null;
    grossProfit: number | null;
    operatingProfit: number | null;
  };
  costCoverage: {
    cancelledWithoutCost?: number;
    totalSalesDocuments: number;
    salesWithExactCost: number;
    missingSalesCost: number;
    percentage: number;
  };
}

export interface AccountingSalesPeriod {
  from: string;
  to: string;
  netClp: number | null;
  documents: number;
  creditNotes: number;
}

export interface AccountingSalesComparison {
  basis: "documentary_issue_date";
  year: number;
  previousYear: number;
  asOf: string;
  current: AccountingSalesPeriod;
  previous: AccountingSalesPeriod;
  previousAnnual: AccountingSalesPeriod;
  difference: number | null;
  growth: number | null;
  monthly: Array<{
    label: string;
    period: string;
    elapsed: boolean;
    partial: boolean;
    current: AccountingSalesPeriod | null;
    previous: AccountingSalesPeriod;
    previousFull: AccountingSalesPeriod;
    difference: number | null;
    growth: number | null;
  }>;
}

export interface AccountingBootstrap {
  entity: AccountingEntity;
  accounts: AccountingAccount[];
  periods: AccountingPeriod[];
  bankAccounts: AccountingBankAccount[];
  bankTransactions: AccountingBankTransaction[];
  bankBalanceSnapshots: AccountingBankBalanceSnapshot[];
  bankReality: AccountingBankReality;
  sources: AccountingSourceDocument[];
  entries: AccountingJournalEntry[];
  receivables: AccountingReceivable[];
  payables: AccountingPayable[];
  checks: AccountingCheck[];
  checkPortfolio?: {
    batchId: string | null;
    fileName: string | null;
    reportedAt: string | null;
    verified: boolean;
    checkIds: string[];
    amountClp: number | null;
    count: number;
    issue: string | null;
  };
  paymentEvents: AccountingPaymentEvent[];
  controls: AccountingControlFinding[];
  batches: AccountingImportBatch[];
  factoSyncRuns: AccountingFactoSyncRun[];
  factoReceivableSyncRuns: AccountingFactoReceivablesSyncRun[];
  summary: AccountingSummary;
  dashboard: AccountingDashboardAnalytics;
  factoFreshness: AccountingFactoFreshness;
  factoReceivables?: AccountingFactoReceivablesSnapshot;
  profile: { role: AccountingRole; permissions: string[] };
}

export interface AccountingImportPreviewRow {
  row_number: number;
  transaction_date: string | null;
  value_date: string | null;
  description: string;
  reference: string | null;
  operation_number: string | null;
  debit: number;
  credit: number;
  amount: number;
  balance: number | null;
  currency: string;
  fingerprint: string;
  errors: string[];
  status: "new" | "duplicate" | "invalid";
}

export interface AccountingImportPreview {
  batch: AccountingImportBatch;
  bankAccount: AccountingBankAccount;
  suggestedExchangeRate: {
    rate: number;
    rate_date: string;
    source: string;
    status: string;
  } | null;
  summary: { total: number; new: number; duplicates: number; errors: number };
  rows: AccountingImportPreviewRow[];
}

export type AccountingFactoExcelProfile =
  | "facto_unpaid_documents"
  | "facto_checks_banco_estado"
  | "facto_cash"
  | "facto_cash_scotiabank"
  | "facto_cash_mercado_pago";

export interface AccountingFactoExcelPreviewRow {
  row_number: number;
  kind: "document_balance" | "check" | "payment_event";
  fingerprint: string;
  errors: string[];
  data: Record<string, unknown>;
}

export interface AccountingFactoExcelPreview {
  batch: AccountingImportBatch;
  profile: AccountingFactoExcelProfile;
  warnings: string[];
  summary: { total: number; new: number; duplicates: number; errors: number; [key: string]: unknown };
  rows: AccountingFactoExcelPreviewRow[];
}

export interface AccountingFactoExcelResult {
  imported: number;
  linked: number;
  unmatched: number;
  duplicates: number;
  invalid: number;
  status: string;
  existing?: boolean;
}

export interface AccountingReconciliationCandidate {
  targetType: "receivable" | "payable";
  targetId: string;
  score: number;
  confidence: "exact" | "high" | "possible";
  suggestedAmount: number;
  evidence: string[];
  dateDifferenceDays: number | null;
  signals: {
    taxId: boolean;
    document: boolean;
    name: number;
    date: boolean;
    amount: "exact" | "partial" | "over" | "different";
  };
  candidate: AccountingReceivable | AccountingPayable;
}

export interface AccountingReconciliationProposal {
  transaction: AccountingBankTransaction;
  allocatedAmount: number;
  remainingAmount: number;
  candidates: AccountingReconciliationCandidate[];
  suggestedPlan: {
    links: Array<{ targetType: "receivable" | "payable"; targetId: string; amount: number }>;
    score: number;
    explanation: string;
  } | null;
}

export interface AccountingExactReconciliationMatch {
  transactionId: string;
  transactionDate: string;
  description: string;
  amountClp: number;
  targetType: "receivable" | "payable";
  targetId: string;
  links?: Array<{ targetType: "receivable" | "payable"; targetId: string; amount: number }>;
  documentNumber: string;
  counterpartyName: string;
  reason: string;
}

export interface AccountingExactReconciliationPreview {
  entityId: string;
  from: string;
  to: string;
  reviewed: number;
  exact: number;
  untouched: number;
  matches: AccountingExactReconciliationMatch[];
  policy: string;
}

export interface AccountingExactReconciliationRunResult extends AccountingExactReconciliationPreview {
  confirmed: number;
  skipped: number;
  errors: Array<{ transactionId: string; error: string }>;
}

export interface AccountingLedgerCoverage {
  entityId: string;
  from: string;
  to: string;
  factoDocuments: number;
  factoDocumentsPending: number;
  confirmedReconciliations: number;
  reconciliationsPending: number;
  postedEntries: number;
  unmatchedBankTransactions: number;
  documentarySalesClp: number;
  documentaryPurchasesClp: number;
  documentaryDifferenceClp: number;
  profitabilityCertified: boolean;
  profitabilityNote: string;
  complete: boolean;
}

export interface AccountingLedgerPrepareResult {
  posted: number;
  skipped: number;
  errors: Array<{ type: string; id: string; error: string }>;
  remaining: number;
  coverage: AccountingLedgerCoverage;
}

export interface AccountingReportRow {
  [key: string]: unknown;
}

export interface AccountingReport {
  kind: "balance8" | "trial" | "journal" | "ledger" | "income" | "cashflow";
  rows: AccountingReportRow[];
  summary?: {
    totals: Record<string, number>;
    losses: number;
    gains: number;
    netResult: number;
    resultType: "profit" | "loss" | "balanced";
    debitCreditDifference: number;
    balanceDifference: number;
    presentationDifference: number;
    balanced: boolean;
    bankReality: AccountingBankReality;
  };
}

export interface AccountingJournalDraft {
  entity_id: string;
  entry_date: string;
  description: string;
  reference?: string;
  currency: string;
  exchange_rate: number;
  status: "draft" | "pending_review" | "validated";
  lines: Array<{
    account_id: string;
    description?: string;
    debit_clp: number;
    credit_clp: number;
    original_amount?: number | null;
    currency?: string;
    exchange_rate?: number;
    cost_center?: string;
  }>;
}
