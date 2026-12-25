import { factoFreshnessLabel } from "./factoFreshnessLabel";
import { factoHistoryStatus } from "./factoSyncStatus";
import { Component, FormEvent, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { reportPeriod } from "./reportNavigation";
import { headings, prepareBalance, type Balance } from "../../lib/balance8";
import { MonthlyVatView } from "./MonthlyVatView";
import { readVat } from "../../lib/monthlyVatApi";
import { vatAnnex, vatAccountProposal } from "../../lib/monthlyVat";
import { DashboardDetailView } from "./DashboardDetailView";
import { LoansView } from "./LoansView";
import { MercadoPagoConnectionPanel } from "./MercadoPagoConnectionPanel";
import { VerifiedFactoCost } from "./VerifiedFactoCost";
import { FactoPostingReview } from "./FactoPostingReview";
import { ReceivablesReview, receivablesNote } from "./ReceivablesReview";
import { InvoiceOffset } from "./InvoiceOffset";
import { useInvoiceOffsets } from "./useInvoiceOffsets";
import { ForeignDocumentaryReview } from "./ForeignDocumentaryReview";
import { ManagementCostsView, ManagementScenario } from "./ManagementCostsView";
import { bankControlValue, parseBankControlNumber } from "./bankBalanceInput";
import { reportedChecks, checkInstrumentDate, checkInvoiceNumbers, checkDepositCandidates } from "./checkPortfolio";
import { CheckPosting } from "./CheckPosting";
import { GroupedCheckDeposit } from "./GroupedCheckDeposit";
import {
  AlertTriangle,
  ArrowRight,
  BadgeDollarSign,
  BarChart3,
  BookOpenCheck,
  CheckCircle2,
  CircleDollarSign,
  ClipboardCheck,
  Download,
  FileCheck2,
  FileSpreadsheet,
  Landmark,
  LayoutDashboard,
  LoaderCircle,
  LockKeyhole,
  Plus,
  ReceiptText,
  RefreshCw,
  Scale,
  ScanSearch,
  Search,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Upload,
  WalletCards,
  X,
} from "lucide-react";
import {
  closeAccountingPeriod,
  applyAccountingFactoReceivablesPreview,
  confirmAccountingBankBalance,
  classifyAccountingPayrollTransaction,
  confirmAccountingFactoExcel,
  confirmAccountingImport,
  confirmAccountingReconciliation,
  createAccountingAccount,
  createAccountingCheck,
  createAccountingEntry,
  downloadAccountingEvidence,
  exportAccountingExcel,
  exportAccountingPdf,
  getAccountingLedgerCoverage,
  getPendingJournalEntries,
  getReceivablesControl,
  getAccountingFactoReceivablesSyncRun,
  getAccountingFactoExcelPreview,
  getAccountingReport,
  postAccountingEntry,
  prepareAccountingLedger,
  previewAccountingFactoExcel,
  previewAccountingImport,
  proposeAccountingReconciliation,
  refreshAccountingControls,
  requestAccountingFactoReceivablesPreview,
  reverseAccountingEntry,
  runExactAccountingReconciliations,
  syncAccountingFacto,
  syncAccountingForeignTrade,
  uploadAccountingEvidence,
} from "../../lib/accountingApi";
import type {
  AccountingAccount,
  AccountingBankTransaction,
  AccountingBootstrap,
  AccountingCheck,
  AccountingDashboardMonth,
  AccountingFactoSyncResult,
  AccountingFactoReceivablesSyncDetail,
  AccountingFactoReceivablesSyncRun,
  AccountingFactoExcelPreview,
  AccountingFactoExcelProfile,
  AccountingExactReconciliationRunResult,
  AccountingImportPreview,
  AccountingImportBatch,
  AccountingJournalDraft,
  AccountingJournalEntry,
  AccountingLedgerCoverage,
  AccountingPayable,
  AccountingReceivable,
  AccountingReconciliationCandidate,
  AccountingReconciliationProposal,
  AccountingReport,
  AccountingView,
} from "../../types/accounting";
import { useAuth } from "../auth/AuthContext";
import { useAccountingCenter } from "./useAccountingCenter";
import {
  filterAndSortReconciliationTransactions,
  identifyPayrollEmployee,
  matchingPostedPayrollDuplicate,
  payrollClassificationLock,
  reconciliationDocumentCandidates,
  type ReconciliationDocumentSort,
  type ReconciliationMovementSort,
} from "./reconciliationSearch";
import "./accountingCenter.css";

const views: Array<{ id: AccountingView; label: string; icon: typeof Landmark }> = [
  { id: "dashboard", label: "Resumen", icon: LayoutDashboard },
  { id: "accounts", label: "Plan de cuentas", icon: BookOpenCheck },
  { id: "ledger", label: "Contabilidad", icon: Scale },
  { id: "facto", label: "Fuentes", icon: RefreshCw },
  { id: "cost-review", label: "Costos de gestion", icon: FileCheck2 },
  { id: "banks", label: "Bancos", icon: Landmark },
  { id: "reconcile", label: "Conciliación", icon: ClipboardCheck },
  { id: "vat", label: "IVA y F29", icon: ReceiptText },
  { id: "receivables", label: "Por cobrar", icon: CircleDollarSign },
  { id: "payables", label: "Por pagar", icon: ReceiptText },
  { id: "checks", label: "Cheques", icon: FileCheck2 },
  { id: "loans", label: "Préstamos", icon: Landmark },
  { id: "periods", label: "Períodos", icon: LockKeyhole },
  { id: "reports", label: "Informes", icon: FileSpreadsheet },
  { id: "controls", label: "Control", icon: ShieldCheck },
];

export function AccountingCenterPage() {
  const { data, error, loading, refresh, lastSuccessfulReadAt } = useAccountingCenter();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const requested = params.get("view") as AccountingView | null;
  const activeView = requested === "detail" || views.some((view) => view.id === requested) ? requested! : "dashboard";
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState("");
  const [feedbackView, setFeedbackView] = useState(activeView);

  function navigate(view: AccountingView) {
    setParams({ view });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function runAction(key: string, action: () => Promise<unknown>, success: string) {
    setFeedbackView(activeView);
    setBusy(key);
    setNotice("");
    setActionError("");
    try {
      await action();
      setNotice(success);
      try { await refresh(); }
      catch { setActionError("La operación se guardó, pero no se pudo refrescar la pantalla. Pulsa Actualizar; no repitas la importación."); }
      return true;
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "No se pudo completar la operación.");
      return false;
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="page-stack accounting-center-page">
      <div className="page-heading accounting-heading">
        <div>
          <p>Información privada de administración y finanzas</p>
          <h1>Finanzas y Contabilidad</h1>
          <span>Contabilidad de doble partida, bancos, cobranza e informes auditables.</span>
        </div>
        <div className="accounting-heading-actions">
          <span className="accounting-private-badge"><LockKeyhole size={15} /> Solo personal autorizado</span>
          <button className="ghost-button" type="button" disabled={loading} onClick={() => void refresh().catch(() => undefined)}>
            <RefreshCw className={loading ? "spin" : ""} size={17} /> Actualizar
          </button>
        </div>
      </div>

      <section className="accounting-principle-band">
        <ShieldCheck size={24} />
        <div><strong>Trazabilidad financiera activa</strong><span>Factura, pago, movimiento bancario, conciliación y asiento se mantienen separados y relacionados. Facto opera en modo solo lectura.</span></div>
      </section>

      <nav className="content-module-tabs accounting-tabs" aria-label="Secciones financieras">
        {views.map((view) => (
          <button key={view.id} className={activeView === view.id ? "active" : ""} type="button" onClick={() => navigate(view.id)}>
            <view.icon size={17} /><span>{view.label}</span>
          </button>
        ))}
      </nav>

      {error ? <div className="notice-banner error" role="alert"><AlertTriangle size={18} /><span>{error}{data ? " Se conservan las cifras de la última lectura; su actualización no está confirmada." : ""}{lastSuccessfulReadAt ? ` Última lectura exitosa del CRM: ${dateTime(lastSuccessfulReadAt)}.` : ""}</span></div> : null}
      {actionError && feedbackView === activeView ? <div className="notice-banner error"><AlertTriangle size={18} /> {actionError}</div> : null}
      {notice && feedbackView === activeView ? <div className="notice-banner success"><CheckCircle2 size={18} /> {notice}</div> : null}
      {loading && !data ? <div className="panel accounting-loading"><LoaderCircle className="spin" /><strong>Consolidando información financiera</strong><span>Validando permisos, períodos y fuentes.</span></div> : null}

      {data ? (
        <>
          {["dashboard", "banks", "facto", "receivables", "payables", "checks"].includes(activeView) ? <AccountingImportStatus data={data} activeView={activeView} busy={busy} runAction={runAction} /> : null}
          {activeView === "dashboard" ? <DashboardView data={data} navigate={navigate} /> : null}
          {activeView === "cost-review" ? <ManagementCostsView data={data} refresh={refresh} /> : null}
          {activeView === "accounts" ? <AccountsView data={data} busy={busy} runAction={runAction} /> : null}
          {activeView === "ledger" ? <LedgerView data={data} busy={busy} runAction={runAction} /> : null}
          {activeView === "detail" ? <DashboardDetailView data={data} /> : null}
          {activeView === "facto" ? <FactoView key={params.toString()} data={data} busy={busy} runAction={runAction} /> : null}
          {activeView === "banks" ? <BankImportView data={data} busy={busy} runAction={runAction} /> : null}
          {activeView === "reconcile" ? <ReconciliationErrorBoundary><ReconciliationView key={params.toString()} data={data} busy={busy} runAction={runAction} /></ReconciliationErrorBoundary> : null}
          {activeView === "receivables" ? <ReceivablesView key={params.toString()} data={data} busy={busy} runAction={runAction} /> : null}
          {activeView === "payables" ? <PayablesView key={params.toString()} data={data} busy={busy} runAction={runAction} /> : null}
          {activeView === "checks" ? <ChecksView key={params.toString()} data={data} busy={busy} runAction={runAction} /> : null}
          {activeView === "loans" ? <LoansView data={data} refresh={refresh} /> : null}
          {activeView === "periods" ? <PeriodsView data={data} isAdmin={user?.role === "administrador"} busy={busy} runAction={runAction} /> : null}
          {activeView === "reports" ? <ReportsView data={data} /> : null}
          {activeView === "vat" ? <MonthlyVatView key={data.entity.id} data={data} refresh={refresh} /> : null}
          {activeView === "controls" ? <ControlsView data={data} busy={busy} runAction={runAction} /> : null}
        </>
      ) : null}
    </section>
  );
}

function factoImportState(batch: AccountingImportBatch): { label: string; action: string; tone: "danger" | "review" | "success" } {
  if (Number(batch.error_count) > 0 || batch.status === "failed") return { label: "Archivo con errores", action: "Revisar errores", tone: "danger" };
  if (batch.summary?.preview_only === true || batch.summary?.source_format === "facto_generic_documents_v1") {
    return { label: "Solo previsualización", action: "Revisar respaldo", tone: "review" };
  }
  if (batch.status === "imported") return { label: "Aplicado", action: "Ver respaldo", tone: "success" };
  if (batch.status === "partial") return { label: "Con observaciones", action: "Revisar", tone: "review" };
  return { label: "Pendiente de aplicar", action: "Revisar y aplicar", tone: "review" };
}

function AccountingImportStatus({ data, activeView, busy, runAction }: ActionViewProps & { activeView: AccountingView }) {
  const [preview, setPreview] = useState<AccountingFactoExcelPreview | null>(null);
  const [opening, setOpening] = useState("");
  const [error, setError] = useState("");
  const groups = new Map<string, AccountingImportBatch[]>();
  for (const batch of [...data.batches].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))) {
    const bank = ["BANCO_ESTADO", "SCOTIABANK", "MERCADO_PAGO"].includes(batch.source_type);
    const collection = batch.source_type === "COLLECTIONS";
    const checks = batch.source_type === "CHECKS";
    if (!bank && !collection && !checks) continue;
    if (activeView === "banks" && !bank || ["receivables", "payables"].includes(activeView) && !collection || activeView === "checks" && !checks) continue;
    const key = bank ? `${humanize(batch.source_type)} ${String(batch.summary?.currency || "CLP")} ${String(batch.summary?.account_hint || "")}` : collection ? "Por cobrar y por pagar" : "Cheques";
    groups.set(key, [...(groups.get(key) || []), batch]);
  }
  async function review(batchId: string) {
    setOpening(batchId); setError("");
    try { setPreview(await getAccountingFactoExcelPreview(batchId)); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo abrir el archivo pendiente."); }
    finally { setOpening(""); }
  }
  if (!groups.size) return null;
  return <section className="accounting-import-status" aria-label="Estado de archivos cargados">
    <h2>Últimos archivos</h2>
    {[...groups].map(([label, batches]) => {
      const latest = batches[0];
      const applied = batches.find((batch) => number(batch.error_count) === 0 && ["imported", "partial"].includes(batch.status) && (batch.status === "imported" || batch.summary?.confirmed_at));
      const pending = latest.status === "previewed";
      const state = factoImportState(latest);
      return <div className="accounting-import-status-row" key={label}>
        <FileSpreadsheet size={19} />
        <div><strong>{label}</strong><span>{latest.file_name}</span><small>Cargado: {dateTime(latest.created_at)}</small>
          {pending ? <small>Último aplicado: {applied ? `${applied.file_name} · ${dateTime(String(applied.summary?.confirmed_at || applied.created_at))}` : "Ninguno"}</small> : null}
        </div>
        <Status value={state.label} tone={state.tone} />
        {(pending || latest.status === "partial") && ["COLLECTIONS", "CHECKS"].includes(latest.source_type) && data.profile.permissions.includes("import") ? <button className="ghost-button" type="button" disabled={Boolean(opening) || Boolean(busy)} onClick={() => void review(latest.id)}><ScanSearch size={16} />{opening === latest.id ? "Abriendo…" : state.action}</button> : null}
      </div>;
    })}
    {error ? <div className="accounting-local-error" role="alert">{error}</div> : null}
    {preview ? <FactoExcelPreviewDialog preview={preview} busy={busy} close={() => setPreview(null)} runAction={runAction} /> : null}
  </section>;
}

class ReconciliationErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[accounting-reconciliation] Error de render recuperado", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="panel accounting-reconciliation-recovery"><AlertTriangle size={28} /><div><h2>No se pudo mostrar esta propuesta</h2><p>La respuesta contenía datos incompletos. La conciliación no fue modificada y puedes volver a cargarla.</p></div><button className="primary-button" type="button" onClick={() => window.location.reload()}><RefreshCw size={17} /> Recargar conciliación</button></section>;
  }
}

function DashboardView({ data, navigate }: { data: AccountingBootstrap; navigate: (view: AccountingView) => void }) {
  const summary = data.summary;
  const dashboard = data.dashboard ?? fallbackDashboard(summary.as_of);
  const result = dashboard.current;
  const expenses = dashboard.expenseBreakdown;
  const factoReceivables = data.factoReceivables;
  const available = number(summary.bank_clp) + number(summary.bank_usd_clp);
  const portfolioChecks = reportedChecks(data).filter((check) => check.status === "portfolio");
  const checksPortfolio = portfolioChecks.reduce((total, check) => total + number(check.amount_clp), 0);
  const receivablesSuppressed = summary.receivables_suppressed === true;
  const position = receivablesSuppressed || data.checkPortfolio?.issue ? null : available + number(summary.receivables) + checksPortfolio - number(summary.payables);
  const factoReceivablesDetail = receivablesSuppressed
    ? "Lectura parcial anterior aislada · requiere corte Facto completo"
    : factoReceivables?.authoritative
    ? `${factoReceivables.documentCount} documento(s) pendientes en Facto · corte ${shortDate(factoReceivables.asOf || summary.as_of)}`
    : factoReceivables?.detailsVerified
      ? `${factoReceivables.documentCount} saldo(s) individual(es) verificado(s) · cartera completa pendiente`
    : "Saldo operativo pendiente de validar con Facto";
  const documentaryBasis = dashboard.basis === "documentary" || dashboard.basis === "mixed";
  const dashboardWarnings = Array.isArray(dashboard.warnings) ? dashboard.warnings : [];
  const resultIsProvisional = summary.provisional || dashboard.costCoverage.missingSalesCost > 0 || documentaryBasis;
  const cards: Array<{ label: string; value: string; detail: string; view: AccountingView; icon: typeof Landmark; tone?: string; trend?: number | null }> = [
    { label: "Disponible", value: clp(available), detail: `${summary.bank_balance_basis === "verified_control" ? "Control bancario verificado" : "Saldo contable"} · CLP ${clp(summary.bank_clp)} · USD equiv. ${clp(summary.bank_usd_clp)}`, view: "banks", icon: WalletCards },
    { label: "Posición financiera", value: position === null ? "En revisión" : clp(position), detail: position === null ? "La cartera debe cuadrarse antes de calcular esta posición" : "Disponible + cobros + cheques − obligaciones", view: "reports", icon: Scale, tone: position !== null && position < 0 ? "danger" : position === null ? "warning" : "positive" },
    { label: "Cuentas por cobrar", value: receivablesSuppressed ? "En revisión" : clp(summary.receivables), detail: factoReceivablesDetail, view: "receivables", icon: CircleDollarSign, tone: receivablesSuppressed || number(summary.receivables_overdue) > 0 ? "warning" : "positive" },
    { label: `Ventas ${dashboard.year}`, value: clp(result.sales), detail: documentaryBasis ? `Incluye ${clp(result.salesPending)} en documentos sin asiento de ingreso` : "Ingresos contabilizados acumulados", view: documentaryBasis ? "facto" : "reports", icon: BadgeDollarSign, trend: dashboard.comparison.sales },
    { label: "Costo de ventas", value: clp(result.costs), detail: `${formatPercent(dashboard.costCoverage.percentage)} de facturas con costo exacto`, view: "ledger", icon: ReceiptText, tone: dashboard.costCoverage.missingSalesCost ? "warning" : "" },
    { label: `Costo laboral ${dashboard.year}`, value: clp(expenses.laborTotal), detail: `Sueldos ${clp(expenses.salaries)} · PREVIRED ${clp(expenses.pensionContributions)}`, view: "ledger", icon: WalletCards },
    { label: "Margen bruto", value: formatPercent(result.grossMargin), detail: `${resultIsProvisional ? "Provisional · " : ""}${clp(result.grossProfit)} después del costo contabilizado`, view: "reports", icon: BarChart3, trend: dashboard.comparison.grossProfit, tone: result.grossProfit < 0 ? "danger" : "positive" },
    { label: "Resultado operativo", value: clp(result.operatingProfit), detail: resultIsProvisional ? "Provisional por cobertura o período abierto" : "Resultado contable del período", view: "reports", icon: result.operatingProfit < 0 ? TrendingDown : TrendingUp, trend: dashboard.comparison.operatingProfit, tone: result.operatingProfit < 0 ? "danger" : "positive" },
  ];
  const bestSalesMonth = dashboard.monthly.reduce<AccountingDashboardMonth | null>((best, month) => !best || month.sales > best.sales ? month : best, null);
  const latestMonth = dashboard.monthly[dashboard.monthly.length - 1] || null;
  const workingCapitalBase = Math.max(available + (receivablesSuppressed ? 0 : number(summary.receivables)) + checksPortfolio, number(summary.payables), 1);
  return (
    <div className="accounting-view-stack">
      <section className="panel accounting-executive-band">
        <div>
          <p>Resumen ejecutivo · {dashboard.year}</p>
          <h2>Posición y desempeño financiero</h2>
          <span>{documentaryBasis ? "Cifras contables y documentos Facto validados" : "Cifras contabilizadas"} entre {shortDate(dashboard.from)} y {shortDate(dashboard.to)}. Cada bloque abre su respaldo operativo.</span>
        </div>
        <div className="accounting-executive-status">
          <span className={`accounting-quality ${resultIsProvisional ? "review" : "ok"}`}>{resultIsProvisional ? "Lectura provisional" : "Información completa"}</span>
          <small>Actualizado al {shortDate(summary.as_of)}</small>
        </div>
      </section>

      <ManagementScenario scenario={result.managementScenario} />
      <section className="accounting-kpi-grid">
        {cards.map((card) => (
          <button key={card.label} className={`accounting-kpi ${card.tone || ""}`} type="button" onClick={() => navigate(card.view)}>
            <card.icon size={20} />
            <div>
              <span>{card.label}</span>
              <strong>{card.value}</strong>
              <small>{card.detail}</small>
              {card.trend !== undefined ? <TrendBadge value={card.trend} /> : null}
            </div>
            <ArrowRight className="accounting-kpi-arrow" size={16} aria-hidden="true" />
          </button>
        ))}
      </section>

      {dashboard.available ? (
        <div className="accounting-analytics-grid">
          <button className="panel accounting-chart-panel" type="button" onClick={() => navigate("reports")}>
            <div className="accounting-panel-heading">
              <div><p>Evolución mensual</p><h2>Ventas, costos y resultado</h2><span>{documentaryBasis ? "Ventas documentales Facto y costos contabilizados; lectura provisional visible." : "Serie obtenida exclusivamente desde asientos contabilizados."}</span></div>
              <ArrowRight size={19} />
            </div>
            <FinancialTrendChart months={dashboard.monthly} />
            <div className="accounting-chart-legend" aria-hidden="true">
              <span><i className="sales" />Ventas</span><span><i className="costs" />Costo de ventas</span><span><i className="profit" />Resultado operativo</span>
            </div>
          </button>

          <button className="panel accounting-result-panel" type="button" onClick={() => navigate("reports")}>
            <div className="accounting-panel-heading">
              <div><p>Estado de resultados</p><h2>Formación del resultado</h2><span>Acumulado a la fecha seleccionada.</span></div>
              <ArrowRight size={19} />
            </div>
            <FinancialResultRows result={result} />
            <div className={`accounting-result-total ${result.operatingProfit < 0 ? "negative" : ""}`}>
              <span>Resultado operativo</span><strong>{clp(result.operatingProfit)}</strong><small>{formatPercent(result.operatingMargin)} sobre ventas</small>
            </div>
          </button>
        </div>
      ) : (
        <section className="panel accounting-analytics-unavailable"><AlertTriangle size={22} /><div><strong>No se pudo construir la tendencia contable</strong><span>Los saldos operativos siguen disponibles. Revisa la función de informes antes de presentar la rentabilidad.</span></div></section>
      )}

      <button className="panel accounting-labor-panel" type="button" onClick={() => navigate("ledger")}>
        <div className="accounting-panel-heading">
          <div><p>Conciliación laboral</p><h2>Sueldos y obligaciones previsionales</h2><span>Movimientos contabilizados entre {shortDate(dashboard.from)} y {shortDate(dashboard.to)}.</span></div>
          <ArrowRight size={19} />
        </div>
        <div className="accounting-labor-grid">
          <div><span>Remuneraciones</span><strong>{clp(expenses.salaries)}</strong><small>Cuenta 6.1.10</small></div>
          <div><span>PREVIRED / cotizaciones</span><strong>{clp(expenses.pensionContributions)}</strong><small>Cuenta 6.1.12</small></div>
          <div><span>Cargas patronales</span><strong>{clp(expenses.employerContributions)}</strong><small>Cuenta 6.1.11</small></div>
          <div className="total"><span>Total laboral</span><strong>{clp(expenses.laborTotal)}</strong><small>Incluido en gastos operacionales</small></div>
        </div>
        <p className="accounting-labor-note"><ShieldCheck size={16} /> Estos importes ya están incluidos una sola vez en los gastos operacionales de {clp(expenses.total)} y en el resultado del período.</p>
      </button>

      {dashboardWarnings.length ? <section className="panel accounting-dashboard-warnings"><AlertTriangle size={20} /><div><strong>Alcance de la lectura</strong>{dashboardWarnings.map((warning) => <span key={warning}>{warning}</span>)}</div></section> : null}

      <div className="accounting-dashboard-grid accounting-liquidity-grid">
        <button className="panel accounting-position-panel" type="button" onClick={() => navigate("reports")}>
          <div className="accounting-panel-heading"><div><p>Estructura financiera</p><h2>Activos líquidos y compromisos</h2><span>Comparación operativa, no reemplaza el balance general.</span></div><ArrowRight size={19} /></div>
          <FinancialPositionRow label="Disponible" value={available} maximum={workingCapitalBase} tone="available" />
          <FinancialPositionRow label="Cuentas por cobrar" value={receivablesSuppressed ? null : number(summary.receivables)} maximum={workingCapitalBase} tone="receivable" />
          <FinancialPositionRow label={data.checkPortfolio?.issue ? "Cheques por revisar" : `Cheques en cartera (${portfolioChecks.length})${data.checkPortfolio?.verified ? " · Informe Facto" : ""}`} value={data.checkPortfolio?.issue ? null : checksPortfolio} maximum={workingCapitalBase} tone="checks" />
          <FinancialPositionRow label="Cuentas por pagar" value={number(summary.payables)} maximum={workingCapitalBase} tone="payable" />
        </button>

        <section className="panel accounting-insight-panel">
          <div className="accounting-panel-heading"><div><p>Lectura ejecutiva</p><h2>Señales del período</h2></div><BarChart3 size={22} /></div>
          <div className="accounting-insight-list">
            <button type="button" onClick={() => navigate("reports")}><span>Mes con mayores ventas</span><strong>{bestSalesMonth ? `${bestSalesMonth.label} · ${clp(bestSalesMonth.sales)}` : "Sin datos"}</strong></button>
            <button type="button" onClick={() => navigate("reports")}><span>Último mes contabilizado</span><strong>{latestMonth ? `${latestMonth.label} · ${formatPercent(latestMonth.operatingMargin)}` : "Sin datos"}</strong><small>Margen operativo</small></button>
            <button type="button" onClick={() => navigate("ledger")}><span>Cobertura del costo</span><strong>{dashboard.costCoverage.salesWithExactCost} de {dashboard.costCoverage.totalSalesDocuments} facturas</strong><small>{dashboard.costCoverage.missingSalesCost ? `${dashboard.costCoverage.missingSalesCost} requieren costo exacto` : "Cobertura completa"}</small></button>
          </div>
        </section>
      </div>

      <div className="accounting-dashboard-grid">
        <section className="panel accounting-overview-card">
          <div className="accounting-panel-heading"><div><p>Estado de consolidación</p><h2>Control operativo</h2></div><span className={`accounting-quality ${summary.provisional ? "review" : "ok"}`}>{summary.provisional ? "Provisional" : "Período cerrado"}</span></div>
          <div className="accounting-control-summary">
            <button type="button" onClick={() => navigate("reconcile")}><strong>{summary.unmatched_bank}</strong><span>movimientos sin conciliar</span></button>
            <button type="button" onClick={() => navigate("ledger")}><strong>{summary.pending_entries}</strong><span>asientos pendientes</span></button>
            <button type="button" onClick={() => navigate("controls")}><strong>{summary.open_controls}</strong><span>controles abiertos</span></button>
          </div>
          <p className="accounting-explanation">Los indicadores nacen de asientos contabilizados y submayores normalizados. Un documento Facto sin asiento puede aparecer en cobranza, pero no altera el balance hasta su contabilización.</p>
        </section>
        <section className="panel accounting-source-card">
          <div className="accounting-panel-heading"><div><p>Fuentes conectadas</p><h2>Evidencia consolidada</h2></div><BadgeDollarSign size={24} /></div>
          <div className="accounting-source-list">
            <button type="button" onClick={() => navigate("facto")}><span>Facto</span><strong>{data.sources.filter((row) => row.source_type === "FACTO").length} documentos</strong></button>
            <button type="button" onClick={() => navigate("banks")}><span>Bancos y Mercado Pago</span><strong>{data.bankTransactions.length} movimientos</strong></button>
            <button type="button" onClick={() => navigate("banks")}><span>Archivos originales</span><strong>{data.batches.length} cargas</strong></button>
          </div>
        </section>
      </div>
    </div>
  );
}

function TrendBadge({ value }: { value: number | null }) {
  if (value === null) return <span className="accounting-trend neutral">Sin base comparable</span>;
  const positive = value >= 0;
  return <span className={`accounting-trend ${positive ? "up" : "down"}`}>{positive ? <TrendingUp size={13} /> : <TrendingDown size={13} />}{positive ? "+" : ""}{value.toLocaleString("es-CL", { maximumFractionDigits: 1 })}% vs. año anterior</span>;
}

function FinancialTrendChart({ months }: { months: AccountingDashboardMonth[] }) {
  if (!months.length) return <div className="accounting-chart-empty">Todavía no hay meses contabilizados.</div>;
  const values = months.flatMap((month) => [month.sales, month.costs, month.operatingProfit]);
  const minimum = Math.min(0, ...values);
  const maximum = Math.max(1, ...values);
  const plotTop = 20;
  const plotBottom = 210;
  const plotLeft = 66;
  const plotRight = 710;
  const y = (value: number) => plotTop + ((maximum - value) / (maximum - minimum || 1)) * (plotBottom - plotTop);
  const x = (index: number) => plotLeft + (index / Math.max(1, months.length - 1)) * (plotRight - plotLeft);
  const pathFor = (field: "sales" | "costs" | "operatingProfit") => months.map((month, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${y(month[field]).toFixed(1)}`).join(" ");
  const ticks = Array.from({ length: 5 }, (_, index) => maximum - ((maximum - minimum) * index) / 4);
  return (
    <div className="accounting-chart-wrap">
      <svg viewBox="0 0 740 250" role="img" aria-label="Tendencia mensual de ventas, costo de ventas y resultado operativo">
        {ticks.map((tick) => <g key={tick}><line x1={plotLeft} x2={plotRight} y1={y(tick)} y2={y(tick)} className="grid" /><text x="58" y={y(tick) + 4} textAnchor="end">{compactClp(tick)}</text></g>)}
        {minimum < 0 ? <line x1={plotLeft} x2={plotRight} y1={y(0)} y2={y(0)} className="zero" /> : null}
        <path d={pathFor("sales")} className="series sales" />
        <path d={pathFor("costs")} className="series costs" />
        <path d={pathFor("operatingProfit")} className="series profit" />
        {months.map((month, index) => <g key={month.period}><text x={x(index)} y="238" textAnchor="middle" className="month">{month.label}</text><circle cx={x(index)} cy={y(month.sales)} r="4" className="point sales"><title>{month.label}: ventas {clp(month.sales)}</title></circle><circle cx={x(index)} cy={y(month.costs)} r="4" className="point costs"><title>{month.label}: costos {clp(month.costs)}</title></circle><circle cx={x(index)} cy={y(month.operatingProfit)} r="4" className="point profit"><title>{month.label}: resultado {clp(month.operatingProfit)}</title></circle></g>)}
      </svg>
    </div>
  );
}

function FinancialResultRows({ result }: { result: AccountingBootstrap["dashboard"]["current"] }) {
  const maximum = Math.max(result.sales, result.costs, result.expenses, Math.abs(result.grossProfit), 1);
  const rows = [
    { label: "Ventas netas", value: result.sales, tone: "sales" },
    { label: "Costo de ventas", value: result.costs, tone: "costs" },
    { label: "Margen bruto", value: result.grossProfit, tone: "gross" },
    { label: "Gastos operacionales", value: result.expenses, tone: "expenses" },
  ];
  return <div className="accounting-result-rows">{rows.map((row) => <div key={row.label}><div><span>{row.label}</span><strong>{clp(row.value)}</strong></div><span className="accounting-result-track"><i className={row.tone} style={{ width: `${Math.max(2, Math.min(100, Math.abs(row.value) / maximum * 100))}%` }} /></span></div>)}</div>;
}

function FinancialPositionRow({ label, value, maximum, tone }: { label: string; value: number | null; maximum: number; tone: string }) {
  const percentage = value === null ? 0 : Math.max(value ? 2 : 0, Math.min(100, value / maximum * 100));
  return <div className="accounting-position-row"><div><span>{label}</span><strong>{value === null ? "En revisión" : clp(value)}</strong></div><span className="accounting-position-track"><i className={tone} style={{ width: `${percentage}%` }} /></span></div>;
}

function formatPercent(value: number | null) {
  return value === null ? "Sin base" : `${value.toLocaleString("es-CL", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

function fallbackDashboard(asOf: string): AccountingBootstrap["dashboard"] {
  const current = { sales: 0, costs: 0, expenses: 0, otherResults: 0, grossProfit: 0, operatingProfit: 0, grossMargin: null, operatingMargin: null };
  const safeAsOf = /^\d{4}-\d{2}-\d{2}$/.test(asOf || "") ? asOf : today();
  return {
    available: false,
    basis: "unavailable",
    warnings: ["No fue posible cargar el análisis financiero."],
    ledgerLines: 0,
    year: Number(safeAsOf.slice(0, 4)),
    from: `${safeAsOf.slice(0, 4)}-01-01`,
    to: safeAsOf,
    monthly: [],
    current,
    previousYear: { ...current },
    expenseBreakdown: { salaries: 0, pensionContributions: 0, employerContributions: 0, laborTotal: 0, legalFees: 0, otherOperatingExpenses: 0, total: 0 },
    comparison: { sales: null, grossProfit: null, operatingProfit: null },
    costCoverage: { totalSalesDocuments: 0, salesWithExactCost: 0, missingSalesCost: 0, percentage: 0 },
  };
}

function compactClp(value: number) {
  return new Intl.NumberFormat("es-CL", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function AccountsView({ data, busy, runAction }: ActionViewProps) {
  const [params,setParams]=useSearchParams();
  const kind=params.get("vatAccount");
  const proposal=data.profile.role==="administrador" && data.profile.permissions.includes("config") &&
    data.entity.functional_currency==="CLP" ? vatAccountProposal(kind,data.accounts) : null;
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const rows = data.accounts.filter((row) => normalize(`${row.code} ${row.name} ${row.classification}`).includes(normalize(search)));
  return (
    <div className="accounting-view-stack"><section className="panel">
      <div className="accounting-panel-heading"><div><p>Estructura central</p><h2>Plan de Cuentas Maestro</h2><span>Cuentas Facto y cuentas exclusivas del CRM pueden mapearse sin duplicarse.</span></div><div className="accounting-source-actions"><SearchField value={search} onChange={setSearch} placeholder="Buscar código o cuenta" />{data.profile.role === "administrador" ? <button className="primary-button" type="button" onClick={() => setShowForm(true)}><Plus size={17} /> Nueva cuenta</button> : null}</div></div>
      <Table headers={["Código", "Cuenta", "Tipo", "Clasificación", "Moneda", "Movimiento"]}>
        {rows.map((row) => <tr key={row.id}><td data-label="Código"><strong>{row.code}</strong></td><td data-label="Cuenta">{row.name}</td><td data-label="Tipo">{accountType(row.account_type)}</td><td data-label="Clasificación">{humanize(row.classification)}</td><td data-label="Moneda">{row.currency || data.entity.functional_currency}</td><td data-label="Movimiento"><Status value={row.allows_posting ? "Imputable" : "Agrupadora"} tone={row.allows_posting ? "success" : "neutral"} /></td></tr>)}
      </Table>
    </section>{showForm || proposal ? <AccountDialog key={proposal?.classification??"manual"}
      data={data} busy={busy} proposal={proposal} runAction={runAction}
      close={() => {setShowForm(false);if(proposal)setParams({view:"vat"},{replace:true});}} /> : null}</div>
  );
}

function AccountDialog({ data, busy, close, runAction, proposal }: ActionViewProps & { close: () => void; proposal: ReturnType<typeof vatAccountProposal> }) {
  const [form, setForm] = useState({ code: "", name: "", parentId: "", accountType: "asset" as AccountingAccount["account_type"], classification: "other", currency: "", allowsPosting: true, ...proposal });
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await runAction("create-account", () => createAccountingAccount({ entityId: data.entity.id, ...form }), "Cuenta contable creada y registrada en auditoría.")) close();
  }
  return <div className="accounting-modal-backdrop"><form className="accounting-modal" onSubmit={(event) => void submit(event)}><div className="accounting-modal-heading"><div><p>Configuración administrativa</p><h2>Nueva cuenta contable</h2></div><button className="icon-button" aria-label="Cerrar" type="button" onClick={close}><X /></button></div><div className="accounting-form-grid"><label>Código<input required maxLength={40} placeholder="Ej. 6.1.04" value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} /></label><label>Nombre<input required maxLength={160} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label><label className="wide">Cuenta padre<select value={form.parentId} onChange={(event) => setForm({ ...form, parentId: event.target.value })}><option value="">Sin cuenta padre</option>{data.accounts.map((account) => <option key={account.id} value={account.id}>{account.code} · {account.name}</option>)}</select></label><label>Tipo<select value={form.accountType} onChange={(event) => setForm({ ...form, accountType: event.target.value as AccountingAccount["account_type"] })}>{(["asset","liability","equity","income","cost","expense","result"] as AccountingAccount["account_type"][]).map((type) => <option key={type} value={type}>{accountType(type)}</option>)}</select></label><label>Clasificación<input required placeholder="Ej. arriendos" value={form.classification} onChange={(event) => setForm({ ...form, classification: event.target.value })} /></label><label>Moneda<input maxLength={3} placeholder={data.entity.functional_currency} value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value.toUpperCase() })} /></label><label className="accounting-check-option"><input checked={form.allowsPosting} type="checkbox" onChange={(event) => setForm({ ...form, allowsPosting: event.target.checked })} /> Permite registrar movimientos</label></div><div className="accounting-modal-actions"><button className="ghost-button" type="button" onClick={close}>Cancelar</button><button className="primary-button" disabled={busy === "create-account"} type="submit">{busy === "create-account" ? "Guardando…" : "Crear cuenta"}</button></div></form></div>;
}

function LedgerView({ data, busy, runAction }: ActionViewProps) {
  const [pending, setPending] = useState<{
    source: AccountingJournalEntry[]; entity: string; rows: AccountingJournalEntry[] | null;
  } | null>(null);
  const entity = data.entity.id;
  const recent = data.entries;
  useEffect(() => {
    let active = true;
    getPendingJournalEntries(entity).then(
      rows => { if (active) setPending({ source: recent, entity, rows }); },
      () => { if (active) setPending({ source: recent, entity, rows: null }); },
    );
    return () => { active = false; };
  }, [entity, recent]);
  const rows = pending?.source === recent && pending.entity === entity ? pending.rows : undefined;
  const pendingIds = new Set(rows?.map(entry => entry.id));
  const entries = rows ? [...rows, ...recent.filter(entry => !pendingIds.has(entry.id))] : recent;
  const [showForm, setShowForm] = useState(false);
  const [from, setFrom] = useState("2026-01-01");
  const [to, setTo] = useState(today());
  const [coverage, setCoverage] = useState<AccountingLedgerCoverage | null>(null);
  const [localError, setLocalError] = useState("");

  async function loadCoverage() {
    setLocalError("");
    try {
      setCoverage(await getAccountingLedgerCoverage({ entityId: data.entity.id, from, to }));
    } catch (caught) {
      setLocalError(caught instanceof Error ? caught.message : "No se pudo revisar la cobertura del libro.");
    }
  }

  async function prepareLedger() {
    let previousRemaining = Number.POSITIVE_INFINITY;
    for (let iteration = 0; iteration < 100; iteration += 1) {
      const result = await prepareAccountingLedger({ entityId: data.entity.id, from, to, batchSize: 25 });
      if (result.errors.length) throw new Error(result.errors.map((item) => item.error).join(" · "));
      if (result.remaining <= 0 || result.posted + result.skipped <= 0 || result.remaining >= previousRemaining) break;
      previousRemaining = result.remaining;
    }
    setCoverage(await getAccountingLedgerCoverage({ entityId: data.entity.id, from, to }));
  }
  async function reverse(entry: AccountingJournalEntry) {
    const reason = window.prompt("Motivo de la reversa contable:")?.trim();
    if (!reason) return;
    const reversalDate = window.prompt("Fecha de reversa (AAAA-MM-DD):", today())?.trim();
    if (!reversalDate) return;
    await runAction(`reverse-${entry.id}`, () => reverseAccountingEntry(entry.id, reversalDate, reason), "Asiento reversado mediante un nuevo comprobante compensatorio.");
  }
  return (
    <div className="accounting-view-stack">
      <section className="panel accounting-automation-panel">
        <div className="accounting-panel-heading"><div><p>Preparación auditable</p><h2>Libro contable 2026</h2><span>Convierte documentos Facto y conciliaciones confirmadas en asientos idempotentes. No inventa costo de venta ni gastos faltantes.</span></div></div>
        <div className="accounting-automation-controls"><label>Desde<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label>Hasta<input max={today()} type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label><button className="ghost-button" disabled={Boolean(busy) || from > to} type="button" onClick={() => void loadCoverage()}><Search size={17} /> Revisar cobertura</button><button className="primary-button" disabled={Boolean(busy) || from > to} type="button" onClick={() => void runAction("prepare-ledger", prepareLedger, "Libro 2026 preparado desde fuentes verificadas, sin duplicar asientos.")}><RefreshCw className={busy === "prepare-ledger" ? "spin" : ""} size={17} /> {busy === "prepare-ledger" ? "Preparando…" : "Preparar libro"}</button></div>
        {localError ? <div className="accounting-local-error">{localError}</div> : null}
        {coverage ? <div className="accounting-coverage-grid"><div><span>Documentos Facto pendientes</span><strong>{coverage.factoDocumentsPending}</strong></div><div><span>Conciliaciones pendientes</span><strong>{coverage.reconciliationsPending}</strong></div><div><span>Asientos contabilizados</span><strong>{coverage.postedEntries}</strong></div><div><span>Movimientos bancarios sin conciliar</span><strong>{coverage.unmatchedBankTransactions}</strong></div><div className="wide"><span>Resultado documental</span><strong>{clp(coverage.documentaryDifferenceClp)}</strong><small>Ventas {clp(coverage.documentarySalesClp)} · compras {clp(coverage.documentaryPurchasesClp)}</small></div></div> : null}
        {coverage && !coverage.profitabilityCertified ? <div className="accounting-provisional-note">Rentabilidad todavía no certificada: el resultado documental no equivale a utilidad mientras falten costo de venta, gastos y conciliaciones.</div> : null}
      </section>
      <section className="panel">
        <div className="accounting-panel-heading"><div><p>Libro central</p><h2>Asientos contables</h2><span>Los asientos contabilizados son inmutables; una corrección genera una reversa.</span></div><button className="primary-button" type="button" onClick={() => setShowForm(true)}><Plus size={17} /> Nuevo asiento</button></div>
        {rows === null && <p role="alert">No se pudieron consultar los pendientes anteriores. Solo se muestran los asientos recientes.</p>}
        {rows === undefined && <p role="status">Consultando pendientes de todos los períodos…</p>}
        <Table headers={["N.º", "Fecha", "Glosa", "Referencia", "Origen", "Estado", "Acción"]}>
          {entries.map((entry) => <tr key={entry.id}><td data-label="N.º">{entry.entry_number}</td><td data-label="Fecha">{date(entry.entry_date)}</td><td data-label="Glosa"><strong>{entry.description}</strong></td><td data-label="Referencia">{entry.reference || "—"}</td><td data-label="Origen">{entry.source_type}</td><td data-label="Estado"><Status value={journalStatus(entry.status)} tone={entry.status === "posted" ? "success" : entry.status === "reversed" ? "danger" : "review"} /></td><td data-label="Acción">{["validated", "pending_review", "draft", "suggested"].includes(entry.status) ? <button className="small-command" disabled={Boolean(busy)} type="button" onClick={() => void runAction(`post-${entry.id}`, () => postAccountingEntry(entry.id), "Asiento contabilizado y auditado.")}>{busy === `post-${entry.id}` ? "Contabilizando…" : "Contabilizar"}</button> : entry.status === "posted" ? <button className="small-command danger" disabled={Boolean(busy)} type="button" onClick={() => void reverse(entry)}>{busy === `reverse-${entry.id}` ? "Reversando…" : "Reversar"}</button> : "—"}</td></tr>)}
        </Table>
      </section>
      {showForm ? <JournalDialog data={data} busy={busy} close={() => setShowForm(false)} runAction={runAction} /> : null}
    </div>
  );
}

function JournalDialog({ data, busy, close, runAction }: ActionViewProps & { close: () => void }) {
  const postingAccounts = data.accounts.filter((account) => account.allows_posting && account.active);
  const initialAccount = postingAccounts[0]?.id || "";
  const [draft, setDraft] = useState<AccountingJournalDraft>({
    entity_id: data.entity.id, entry_date: today(), description: "", reference: "", currency: "CLP", exchange_rate: 1, status: "pending_review",
    lines: [{ account_id: initialAccount, debit_clp: 0, credit_clp: 0 }, { account_id: initialAccount, debit_clp: 0, credit_clp: 0 }],
  });
  const debit = draft.lines.reduce((sum, line) => sum + number(line.debit_clp), 0);
  const credit = draft.lines.reduce((sum, line) => sum + number(line.credit_clp), 0);
  function updateLine(index: number, changes: Partial<AccountingJournalDraft["lines"][number]>) { setDraft((current) => ({ ...current, lines: current.lines.map((line, lineIndex) => lineIndex === index ? { ...line, ...changes } : line) })); }
  async function submit(event: FormEvent) {
    event.preventDefault();
    await runAction("create-entry", () => createAccountingEntry(draft), "Asiento guardado para revisión.");
    close();
  }
  return <div className="accounting-modal-backdrop" role="presentation"><form className="accounting-modal" onSubmit={(event) => void submit(event)}><div className="accounting-modal-heading"><div><p>Registro auditable</p><h2>Nuevo asiento contable</h2></div><button className="icon-button" type="button" aria-label="Cerrar" onClick={close}><X /></button></div><div className="accounting-form-grid"><label>Fecha<input required type="date" value={draft.entry_date} onChange={(event) => setDraft({ ...draft, entry_date: event.target.value })} /></label><label>Referencia<input value={draft.reference} onChange={(event) => setDraft({ ...draft, reference: event.target.value })} /></label><label className="wide">Glosa<input required minLength={3} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label></div><div className="accounting-entry-lines">{draft.lines.map((line, index) => <div className="accounting-entry-line" key={index}><label>Cuenta<select required value={line.account_id} onChange={(event) => updateLine(index, { account_id: event.target.value })}>{postingAccounts.map((account) => <option key={account.id} value={account.id}>{account.code} · {account.name}</option>)}</select></label><label>Debe CLP<input min="0" step="0.01" type="number" value={line.debit_clp || ""} onChange={(event) => updateLine(index, { debit_clp: Number(event.target.value), credit_clp: 0 })} /></label><label>Haber CLP<input min="0" step="0.01" type="number" value={line.credit_clp || ""} onChange={(event) => updateLine(index, { credit_clp: Number(event.target.value), debit_clp: 0 })} /></label>{draft.lines.length > 2 ? <button className="icon-button" type="button" aria-label="Eliminar línea" onClick={() => setDraft((current) => ({ ...current, lines: current.lines.filter((_, lineIndex) => lineIndex !== index) }))}><X size={17} /></button> : null}</div>)}</div><button className="small-command" type="button" onClick={() => setDraft((current) => ({ ...current, lines: [...current.lines, { account_id: initialAccount, debit_clp: 0, credit_clp: 0 }] }))}><Plus size={15} /> Agregar línea</button><div className={`accounting-balance-check ${debit > 0 && debit === credit ? "ok" : "review"}`}><span>Debe {clp(debit)}</span><span>Haber {clp(credit)}</span><strong>{debit > 0 && debit === credit ? "Cuadrado" : `Diferencia ${clp(debit - credit)}`}</strong></div><div className="accounting-modal-actions"><button className="ghost-button" type="button" onClick={close}>Cancelar</button><button className="primary-button" disabled={busy === "create-entry" || debit <= 0 || debit !== credit} type="submit">{busy === "create-entry" ? "Guardando…" : "Guardar para revisión"}</button></div></form></div>;
}

const factoExcelProfiles: Array<{ id: AccountingFactoExcelProfile; label: string; help: string }> = [
  { id: "facto_unpaid_documents", label: "Documentos impagos · por cobrar y por pagar", help: "Facturas emitidas: por cobrar. Facturas recibidas: por pagar. Abonos informados por Facto, separados de la conciliación bancaria." },
  { id: "facto_checks_banco_estado", label: "Cheques Facto · flujo BancoEstado", help: "Conserva banco emisor y espera su cobro en la futura cartola BancoEstado." },
  { id: "facto_cash_scotiabank", label: "Movimientos Facto · Scotiabank", help: "Registra evidencia de cobros y pagos pendiente de cartola bancaria." },
  { id: "facto_cash_mercado_pago", label: "Movimientos Facto · Mercado Pago", help: "Registra eventos Facto pendientes de conciliación con Mercado Pago." },
  { id: "facto_cash", label: "Movimiento de caja general Facto", help: "Consolida todos los métodos y evita duplicar eventos ya presentes en archivos específicos." },
];

function FactoView({ data, busy, runAction, excelOnly = false, excelProfile }: ActionViewProps & { excelOnly?: boolean; excelProfile?: AccountingFactoExcelProfile }) {
  const sources = data.sources.filter((row) => row.source_type === "FACTO" || row.source_type === "COMERCIO_EXTERIOR");
  const [fromDate, setFromDate] = useState("2026-01-01");
  const [toDate, setToDate] = useState(today());
  const [result, setResult] = useState<AccountingFactoSyncResult | null>(null);
  const [receivablesPreview, setReceivablesPreview] = useState<AccountingFactoReceivablesSyncDetail | null>(null);
  const [receivablesPreviewLoading, setReceivablesPreviewLoading] = useState(false);
  const [receivablesError, setReceivablesError] = useState("");
  const [documentParams] = useSearchParams();
  const documentId = documentParams.get("document");
  const [query, setQuery] = useState(documentParams.get("search") || "");
  const [documentFrom, setDocumentFrom] = useState(reportPeriod(documentParams, `${today().slice(0, 4)}-01-01`, today()).from);
  const [documentTo, setDocumentTo] = useState(reportPeriod(documentParams, `${today().slice(0, 4)}-01-01`, today()).to);
  const [sourceFilter, setSourceFilter] = useState(documentParams.get("source") || "all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState(documentParams.get("type") || "all");
  const [profile, setProfile] = useState<AccountingFactoExcelProfile>(excelProfile || "facto_unpaid_documents");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<AccountingFactoExcelPreview | null>(null);
  const [localError, setLocalError] = useState("");
  const [preparingExcel, setPreparingExcel] = useState(false);
  const [completeReport, setCompleteReport] = useState(false);
  const [generalListPreview, setGeneralListPreview] = useState(false);
  const selectedProfile = factoExcelProfiles.find((item) => item.id === profile)!;
  const supportBatches = data.batches.filter((batch) => excelProfile ? batch.import_profile === excelProfile : ["COLLECTIONS", "CHECKS", "PAYMENTS"].includes(batch.source_type));
  const normalizedQuery = normalize(query);
  const filteredSources = sources.filter((row) => {
    if (documentId) return row.id === documentId;
    const matchesQuery = !normalizedQuery || normalize([row.folio, row.counterpart_name, row.counterpart_tax_id, row.document_type, documentTypeLabel(row.document_type), row.reference_label].filter(Boolean).join(" ")).includes(normalizedQuery);
    const matchesFrom = !documentFrom || !row.issued_on || row.issued_on.slice(0, 10) >= documentFrom;
    const matchesTo = !documentTo || !row.issued_on || row.issued_on.slice(0, 10) <= documentTo;
    const matchesSource = sourceFilter === "all" || row.source_type === sourceFilter;
    const matchesStatus = statusFilter === "all" || (statusFilter === "posted" ? Boolean(row.journal_entry_id) || row.status === "posted" : row.status === statusFilter || row.data_quality === statusFilter);
    const matchesType = typeFilter === "all" || (typeFilter === "exempt" ? row.document_type.includes("exempt") : typeFilter === "credit" ? row.document_type.includes("credit_note") : typeFilter === "international" ? row.document_type === "purchase_document" : typeFilter === "domestic" ? row.document_type.startsWith("purchase_") && row.document_type !== "purchase_document" : typeFilter === "purchases" ? row.document_type.startsWith("purchase_") : row.document_type.startsWith(typeFilter));
    return matchesQuery && matchesFrom && matchesTo && matchesSource && matchesStatus && matchesType;
  });

  useEffect(() => {
    const runId = receivablesPreview?.run.id;
    const status = receivablesPreview?.run.status;
    if (!runId || !["pending", "running", "applying"].includes(String(status || ""))) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void getAccountingFactoReceivablesSyncRun(runId).then((detail) => {
        if (!cancelled) setReceivablesPreview(detail);
      }).catch(() => undefined);
    }, 2_500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [receivablesPreview?.run.id, receivablesPreview?.run.status]);

  async function syncFactoRange() {
    await runAction("facto", async () => {
      const response = await syncAccountingFacto({ fromDate, toDate });
      setResult(response);
      return response;
    }, "Documentos Facto actualizados. Esta sincronización no incluye asientos ni costos del Libro Diario.");
  }

  async function loadReceivablesPreview(runId: string) {
    setReceivablesError("");
    setReceivablesPreviewLoading(true);
    try {
      setReceivablesPreview(await getAccountingFactoReceivablesSyncRun(runId));
    } catch (caught) {
      setReceivablesError(caught instanceof Error ? caught.message : "No se pudo abrir la previsualización Facto.");
    } finally {
      setReceivablesPreviewLoading(false);
    }
  }

  async function requestReceivablesPreview() {
    let queuedRunId = "";
    const queued = await runAction("facto-receivables-preview", async () => {
      const response = await requestAccountingFactoReceivablesPreview({ fromDate, toDate, triggerType: "manual" });
      queuedRunId = response.runId;
      return response;
    }, "Lectura Facto solicitada en modo previsualización. No se modificó ningún saldo.");
    if (queued && queuedRunId) await loadReceivablesPreview(queuedRunId);
  }

  async function prepareFactoExcel() {
    if (!file || preparingExcel) return;
    setLocalError("");
    if (profile === "facto_unpaid_documents" && !generalListPreview && (!completeReport || !fromDate || !toDate || fromDate > toDate || toDate > today())) {
      setLocalError("Confirma el reporte completo y revisa las fechas del período.");
      return;
    }
    if (!/\.(xls|xlsx)$/i.test(file.name) || file.size > 25 * 1024 * 1024 || file.size === 0) {
      setLocalError("Selecciona un Excel XLS o XLSX válido de hasta 25 MB.");
      return;
    }
    setPreparingExcel(true);
    try {
      const storagePath = await uploadAccountingEvidence(data.entity.id, file);
      setPreview(await previewAccountingFactoExcel({
        entityId: data.entity.id,
        profile,
        storagePath,
        fileName: file.name,
        fromDate,
        toDate,
        completeReport: generalListPreview ? false : completeReport,
      }));
    } catch (caught) {
      setLocalError(caught instanceof Error ? caught.message : "No se pudo analizar el respaldo Facto.");
    } finally {
      setPreparingExcel(false);
    }
  }

  return <div className="accounting-view-stack">
    {!excelOnly && !documentId ? <>
    <section className="panel accounting-facto-browser-sync">
      <div className="accounting-panel-heading"><div><p>API primero · navegador complementario</p><h2>Previsualizar cobranza Facto</h2><span>Consulta documentos por API y usa navegación de solo lectura únicamente para saldos, vencimientos y pagos parciales que la API no entrega.</span></div><ShieldCheck size={24} /></div>
      <div className="accounting-facto-range"><label>Desde<input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label><label>Hasta<input type="date" max={today()} value={toDate} onChange={(event) => setToDate(event.target.value)} /></label><button className="primary-button" disabled={Boolean(busy) || !fromDate || !toDate || fromDate > toDate} type="button" onClick={() => void requestReceivablesPreview()}><ScanSearch className={busy === "facto-receivables-preview" ? "spin" : ""} size={17} /> {busy === "facto-receivables-preview" ? "Solicitando…" : "Preparar previsualización"}</button></div>
      <div className="accounting-source-note"><ShieldCheck size={16} /><span>La preparación no cambia cuentas por cobrar. Después podrás revisar cada alta, actualización o cierre antes de aplicarlo. Facto permanece en modo solo lectura.</span></div>
      {receivablesError ? <div className="accounting-local-error"><AlertTriangle size={16} />{receivablesError}</div> : null}
      <div className="accounting-facto-history accounting-facto-browser-history"><h3>Lecturas de cobranza</h3>{(data.factoReceivableSyncRuns || []).length ? (data.factoReceivableSyncRuns || []).map((run) => <article key={run.id}><div><strong>{date(run.from_date)} al {date(run.to_date)}</strong><span>{dateTime(run.created_at)} · {factoReceivableRunMethod(run)}</span></div><Status value={factoReceivableRunStatus(run.status)} tone={factoReceivableRunTone(run.status)} /><p>{factoReceivableRunSummary(run)}</p><button className="small-command" disabled={receivablesPreviewLoading} type="button" onClick={() => void loadReceivablesPreview(run.id)}>{receivablesPreviewLoading ? "Abriendo…" : "Revisar"}</button></article>) : <Empty icon={ScanSearch} text="Todavía no hay lecturas automáticas de cobranza." />}</div>
    </section>
    <section className="panel accounting-facto-sync">
      <div className="accounting-panel-heading"><div><p>Integración Facto en solo lectura</p><h2>Carga histórica con respaldo</h2><span>Los documentos y saldos de cobranza individualizados se actualizan desde Facto. Los pagos bancarios conservan su conciliación independiente.</span></div><button className="ghost-button" disabled={Boolean(busy)} type="button" onClick={() => void runAction("foreign-trade", syncAccountingForeignTrade, "Comercio Exterior sincronizado como evidencia; ningún costo fue contabilizado automáticamente.")}><RefreshCw className={busy === "foreign-trade" ? "spin" : ""} size={17} /> Comercio Exterior</button></div>
      <div className="accounting-facto-range"><label>Desde<input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label><label>Hasta<input type="date" max={today()} value={toDate} onChange={(event) => setToDate(event.target.value)} /></label><button className="primary-button" disabled={Boolean(busy) || !fromDate || !toDate || fromDate > toDate} type="button" onClick={() => void syncFactoRange()}><RefreshCw className={busy === "facto" ? "spin" : ""} size={17} /> {busy === "facto" ? "Consolidando…" : "Actualizar ahora"}</button></div>
      <div className="accounting-facto-freshness"><span><strong>Última lectura del conector</strong>{data.factoFreshness.integrationUpdatedAt ? dateTime(data.factoFreshness.integrationUpdatedAt) : "Sin lectura disponible"}</span><span><strong>Última consolidación exitosa</strong>{data.factoFreshness.state && data.factoFreshness.accountingSyncedAt ? dateTime(data.factoFreshness.accountingSyncedAt) : "Sin éxito confirmado"}</span><span><strong>Último intento de consolidación</strong>{data.factoFreshness.lastAttemptAt ? dateTime(data.factoFreshness.lastAttemptAt) : "Sin intento confirmado"}{data.factoFreshness.lastAttemptStatus ? ` · ${humanize(data.factoFreshness.lastAttemptStatus)}` : ""}</span><Status value={factoFreshnessLabel(data.factoFreshness.state)} tone={data.factoFreshness.state === "mirror_consolidated" ? "success" : "review"} /></div>
      <p className="accounting-source-note">La consolidación corresponde al período solicitado y usa el espejo disponible del conector. No confirma una consulta en vivo a Facto; las lecturas de más de 24 horas requieren revisión.</p>
      {result ? <div className="accounting-facto-result"><strong>{result.accepted} documentos del período</strong><span>{result.inserted} nuevos · {result.updated} actualizados · {result.backups} respaldos de origen</span><small>{result.receivables} cuentas por cobrar · {result.payables} cuentas por pagar · {result.reportedBalances} saldos Facto actualizados · {result.inconsistent} por revisar</small></div> : null}
      <div className="accounting-facto-history"><h3>Historial de sincronización API</h3>{data.factoSyncRuns.length ? data.factoSyncRuns.map((run) => <article key={run.id}><div><strong>{date(run.from_date)} al {date(run.to_date)}</strong><span>{dateTime(run.created_at)}</span></div><Status value={factoHistoryStatus(run).label} tone={factoHistoryStatus(run).tone} /><p>{run.in_range_records} documentos · {run.inserted_records} nuevos · {run.updated_records} actualizados · {run.inconsistent_records} observaciones</p>{run.error_message ? <small>{run.error_message}</small> : null}</article>) : <Empty icon={RefreshCw} text="Todavía no hay cargas históricas registradas." />}</div>
    </section>

    </> : null}
    <div className="accounting-facto-support-grid" hidden={!excelOnly && Boolean(documentId)}>
      <section className="panel accounting-import-card">
        <div className="accounting-panel-heading"><div><p>Información complementaria</p><h2>{excelProfile === "facto_checks_banco_estado" ? "Cargar listado de cheques Facto" : "Cargar Excel de Facto"}</h2><span>Se conserva el archivo original, se previsualiza y solo después de confirmar se integra.</span></div><FileSpreadsheet size={24} /></div>
        {!excelProfile ? <label>Contenido del archivo<select disabled={preparingExcel} value={profile} onChange={(event) => { setProfile(event.target.value as AccountingFactoExcelProfile); setCompleteReport(false); setGeneralListPreview(false); setLocalError(""); }}>{factoExcelProfiles.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label> : null}
        <p className="accounting-profile-help">{selectedProfile.help}</p>
        {profile === "facto_unpaid_documents" ? <>
          <div className="accounting-form-grid"><label>Emisión desde<input disabled={preparingExcel} type="date" value={fromDate} onChange={(event) => { setFromDate(event.target.value); setCompleteReport(false); }} /></label><label>Emisión hasta<input disabled={preparingExcel} type="date" max={today()} value={toDate} onChange={(event) => { setToDate(event.target.value); setCompleteReport(false); }} /></label></div>
          <label className="accounting-report-confirmation"><input type="checkbox" disabled={preparingExcel} checked={generalListPreview} onChange={(event) => { setGeneralListPreview(event.target.checked); setCompleteReport(false); }} /><span>Solo previsualizar listado general Facto (Documento / Folio Documento). No declara una cartera completa ni actualiza saldos.</span></label>
          {!generalListPreview ? <label className="accounting-report-confirmation"><input type="checkbox" disabled={preparingExcel} checked={completeReport} onChange={(event) => setCompleteReport(event.target.checked)} /><span>El reporte incluye todos los documentos impagos del período, sin filtros de cliente, proveedor ni tipo de documento.</span></label> : <p className="accounting-table-note">El servidor verificará el formato. Un reporte antiguo sigue requiriendo la confirmación de cartera completa.</p>}
        </> : null}
        <label className="accounting-file-drop"><Upload size={30} /><strong>{file?.name || "Selecciona un archivo Excel"}</strong><span>XLS o XLSX · máximo 25 MB · original privado</span><input disabled={preparingExcel} accept=".xls,.xlsx" type="file" onChange={(event) => { setFile(event.target.files?.[0] || null); setCompleteReport(false); setLocalError(""); }} /></label>
        {localError ? <div className="accounting-local-error"><AlertTriangle size={16} />{localError}</div> : null}
        <button className="primary-button" disabled={!file || Boolean(busy) || preparingExcel || (profile === "facto_unpaid_documents" && !generalListPreview && (!completeReport || !fromDate || !toDate || fromDate > toDate || toDate > today()))} type="button" onClick={() => void prepareFactoExcel()}><Search size={17} /> {preparingExcel ? "Validando Excel…" : "Previsualizar y validar"}</button>
      </section>
      <section className="panel accounting-import-history">
        <div className="accounting-panel-heading"><div><p>Respaldo y trazabilidad</p><h2>{excelProfile === "facto_checks_banco_estado" ? "Historial de cheques" : "Archivos complementarios"}</h2><span>No reemplazan cartolas bancarias ni crean ingresos duplicados.</span></div></div>
        {supportBatches.length ? <div className="accounting-history-list">{supportBatches.map((batch) => {
          const state = factoImportState(batch);
          return <article key={batch.id}><FileSpreadsheet className="accounting-history-icon" size={18} />
            <div className="accounting-history-main"><strong title={batch.file_name}>{batch.file_name}</strong><span>{factoProfileLabel(batch.import_profile)} · {dateTime(batch.created_at)}</span></div>
            <small>{batch.new_count} {batch.source_type === "CHECKS" ? batch.status === "previewed" ? "filas válidas" : "cheques procesados" : "nuevos"} · {batch.duplicate_count} duplicados · {batch.error_count} errores</small>
            <div className="accounting-history-actions"><Status value={state.label} tone={state.tone} />{batch.storage_path ? <button aria-label={`Descargar ${batch.file_name}`} className="icon-button" title="Descargar original" type="button" onClick={() => void runAction(`download-${batch.id}`, () => downloadAccountingEvidence(batch.storage_path!, batch.file_name), "Respaldo descargado.")}><Download size={16} /></button> : null}</div>
          </article>;
        })}</div> : <Empty icon={FileSpreadsheet} text="Aún no hay archivos Facto complementarios." />}
      </section>
    </div>

    {!excelOnly ? <section className="panel">
      <div className="accounting-panel-heading"><div><p>Evidencia normalizada</p><h2>{documentId ? "Documento seleccionado" : "Documentos financieros"}</h2>{documentId ? <Link to="/finanzas-contabilidad?view=facto">Ver todos los documentos</Link> : <span>Busca por cliente, proveedor, RUT o folio y combina filtros de fecha, fuente y estado.</span>}</div><strong>{filteredSources.length} de {sources.length}</strong></div>
      {!documentId && <><div className="accounting-filter-grid"><SearchField value={query} onChange={setQuery} placeholder="Nombre, RUT, folio o documento" /><label>Desde<input type="date" value={documentFrom} onChange={(event) => setDocumentFrom(event.target.value)} /></label><label>Hasta<input type="date" value={documentTo} onChange={(event) => setDocumentTo(event.target.value)} /></label><label>Fuente<select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}><option value="all">Todas</option><option value="FACTO">Facto</option><option value="COMERCIO_EXTERIOR">Comercio Exterior</option></select></label><label>Estado<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">Todos</option><option value="validated">Validado</option><option value="extracted">Extraído</option><option value="inconsistent">Inconsistente</option><option value="pending">Pendiente</option><option value="posted">Contabilizado</option></select></label></div>
      <div className="accounting-inline-stats"><span><strong>{sources.filter((row) => row.source_type === "FACTO").length}</strong> Facto</span><span><strong>{sources.filter((row) => row.source_type === "COMERCIO_EXTERIOR").length}</strong> Comercio Exterior</span><span><strong>{sources.filter((row) => row.status === "inconsistent").length}</strong> requieren revisión</span><span><strong>{data.paymentEvents.filter((row) => row.matching_status !== "reconciled").length}</strong> eventos de pago por conciliar</span></div>
      <label>Tipo de documento<select value={typeFilter} onChange={event => setTypeFilter(event.target.value)}><option value="all">Todos los documentos</option><option value="sales_">Ventas</option><option value="purchases">Compras</option><option value="domestic">Compras nacionales</option><option value="exempt">Facturas y boletas exentas</option><option value="credit">Notas de crédito</option><option value="international">Compras internacionales recibidas</option></select></label></>}
      {filteredSources.length ? <Table headers={["Fuente", "Fecha", "Documento", "Contraparte", "Total", "Calidad", "Estado"]}>{filteredSources.map((row) => <tr key={row.id}><td data-label="Fuente"><Status value={row.source_type === "FACTO" ? "Facto" : "Comercio Exterior"} tone="neutral" /></td><td data-label="Fecha">{date(row.issued_on)}</td><td data-label="Documento"><strong>{documentTypeLabel(row.document_type)} {row.folio || ""}</strong>{row.reference_label ? <small>{row.reference_label}</small> : null}</td><td data-label="Contraparte">{row.counterpart_name || "Sin identificar"}<small>{row.counterpart_tax_id || ""}</small></td><td data-label="Total">{clp(row.total_clp)}<small>{row.currency !== "CLP" ? `${money(row.total_amount)} ${row.currency}` : ""}</small></td><td data-label="Calidad"><Status value={humanize(row.data_quality)} tone={row.data_quality === "validated" ? "success" : "review"} /></td><td data-label="Estado">{row.journal_entry_id ? "Contabilizado" : humanize(row.status)}</td></tr>)}</Table> : <Empty icon={Search} text="No hay documentos que coincidan con estos filtros." />}
    </section>
    : null}
    {preview ? <FactoExcelPreviewDialog preview={preview} busy={busy} close={() => setPreview(null)} runAction={runAction} /> : null}
    {!excelOnly && data.profile.role === "administrador" ? <ForeignDocumentaryReview entityId={data.entity.id} sources={filteredSources}
      onReviewed={() => runAction("refresh-foreign-review", async () => undefined, "Confirmacion documental guardada. Sin asientos ni movimientos de inventario.")} /> : null}
    {!excelOnly && filteredSources.filter(row => row.documentary_review?.status === "confirmed").map(row => <div className="accounting-info-strip" key={`review-${row.id}`}>
      <span>Factura {row.folio}: validada. Contabilizacion en Facto confirmada por el usuario; no implica asiento en CRM.</span>
      {data.profile.role === "administrador" && row.foreign_trade_operation_id ? <Link to={`/comercio-exterior?view=operations&operation=${row.foreign_trade_operation_id}`}>Importacion {row.documentary_review?.proforma || row.documentary_review?.operation_reference}</Link> : null}
    </div>)}
    {!excelOnly && documentId && data.profile.permissions.includes("post") && filteredSources.length === 1 ? <FactoPostingReview key={`posting-${filteredSources[0].id}`} entityId={data.entity.id} source={filteredSources[0]} onPosted={() => runAction("refresh-facto-posting", () => refreshAccountingControls(data.entity.id), "Asiento del documento verificado; informes actualizados.")} /> : null}
    {!excelOnly && documentId && ["administrador", "finanzas"].includes(data.profile.role) && filteredSources.length === 1 ? <VerifiedFactoCost key={filteredSources[0].id} entityId={data.entity.id} source={filteredSources[0]} periods={data.periods} onImported={() => runAction("refresh-verified-cost", () => refreshAccountingControls(data.entity.id), "Costo Facto verificado; informes actualizados.")} /> : null}
    {receivablesPreview ? <FactoReceivablesPreviewDialog detail={receivablesPreview} busy={busy} close={() => setReceivablesPreview(null)} runAction={runAction} /> : null}
  </div>;
}

function FactoReceivablesPreviewDialog({ detail, busy, close, runAction }: {
  detail: AccountingFactoReceivablesSyncDetail;
  busy: string;
  close: () => void;
  runAction: ActionRunner;
}) {
  const { run, items, events } = detail;
  const counts = items.reduce<Record<string, number>>((result, item) => {
    result[item.action] = (result[item.action] || 0) + 1;
    return result;
  }, {});
  const blockers = (counts.ambiguous || 0) + (counts.invalid || 0);
  const coverageComplete = run.coverage.complete === true;
  const canApply = run.status === "preview_ready" && coverageComplete && blockers === 0 && items.length > 0;

  async function applyPreview() {
    const applied = await runAction(
      "apply-facto-receivables",
      () => applyAccountingFactoReceivablesPreview(run.id),
      "Cobranza Facto actualizada desde la previsualización aprobada. Bancos y contabilidad no fueron modificados.",
    );
    if (applied) close();
  }

  return <div className="accounting-modal-backdrop"><section className="accounting-modal wide accounting-facto-preview-modal"><div className="accounting-modal-heading"><div><p>Revisión humana obligatoria</p><h2>Previsualización de cobranza Facto</h2><span>{date(run.from_date)} al {date(run.to_date)} · {factoReceivableRunStatus(run.status)}</span></div><button className="icon-button" aria-label="Cerrar" type="button" onClick={close}><X /></button></div>
    <div className="accounting-preview-kpis"><span><strong>{items.length}</strong>Documentos</span><span className="positive"><strong>{counts.create || 0}</strong>Nuevos</span><span><strong>{counts.update || 0}</strong>Actualizan</span><span><strong>{counts.close || 0}</strong>Pagados</span><span className={blockers ? "warning" : "positive"}><strong>{blockers}</strong>Por revisar</span></div>
    <div className="accounting-source-note"><ShieldCheck size={16} /><span>Esta lectura separa documento, pago, banco y asiento. Al aprobar solo se actualiza el saldo operativo informado por Facto; no se inventa un abono ni se contabiliza caja.</span></div>
    {!coverageComplete ? <div className="accounting-review-note"><AlertTriangle size={16} /><span>{run.error_message || "La extracción todavía está en curso o quedó incompleta. No puede aplicarse."}</span></div> : null}
    {blockers ? <div className="accounting-review-note"><AlertTriangle size={16} /><span>Hay {blockers} documento(s) ambiguo(s) o inválido(s). Ningún cambio puede aplicarse hasta resolverlos en una nueva lectura.</span></div> : null}
    {items.length ? <Table headers={["Acción", "Documento", "Cliente", "Emisión / vencimiento", "Original", "Saldo anterior", "Saldo Facto", "Validación"]}>{items.map((item) => {
      const next = item.normalized_payload;
      const previous = item.previous_payload;
      const previousBalance = previous.facto_reported_balance_clp ?? previous.crm_balance_clp;
      return <tr key={item.id}><td data-label="Acción"><Status value={factoReceivableAction(item.action)} tone={factoReceivableActionTone(item.action)} /></td><td data-label="Documento"><strong>{String(next.folio || "Sin folio")}</strong><small>{humanize(String(next.document_type || "documento"))}</small></td><td data-label="Cliente">{String(next.customer_name || "Sin identificar")}<small>{String(next.customer_tax_id || "")}</small></td><td data-label="Emisión / vencimiento">{date(String(next.issued_on || ""))}<small>{next.due_on ? `Vence ${date(String(next.due_on))}` : "Sin vencimiento informado"}</small></td><td data-label="Original">{clp(number(next.original_amount_clp))}</td><td data-label="Saldo anterior">{previousBalance === null || previousBalance === undefined ? "—" : clp(number(previousBalance))}</td><td data-label="Saldo Facto"><strong>{clp(number(next.outstanding_amount_clp))}</strong>{number(next.reported_paid_amount_clp) > 0 ? <small>Pagado informado {clp(number(next.reported_paid_amount_clp))}</small> : null}</td><td data-label="Validación">{item.validation_errors.length ? <Status value={item.validation_errors.map(humanize).join(" · ")} tone="danger" /> : <Status value={item.match_confidence === "exact" ? "Coincidencia exacta" : "Verificado"} tone="success" />}</td></tr>;
    })}</Table> : <Empty icon={run.status === "pending" || run.status === "running" ? LoaderCircle : ScanSearch} text={run.status === "pending" || run.status === "running" ? "El worker local todavía está consultando Facto." : "La lectura no entregó documentos aplicables."} />}
    {events.length ? <div className="accounting-sync-events"><h3>Trazabilidad de la lectura</h3>{events.map((event) => <p key={event.id}><span>{dateTime(event.created_at)}</span><strong>{humanize(event.stage)}</strong>{event.message}</p>)}</div> : null}
    <div className="accounting-modal-actions"><button className="ghost-button" type="button" onClick={close}>Cerrar</button><button className="primary-button" disabled={!canApply || Boolean(busy)} type="button" onClick={() => void applyPreview()}>{busy === "apply-facto-receivables" ? "Aplicando…" : "Aprobar y actualizar cobranza"}</button></div>
  </section></div>;
}

function FactoExcelPreviewDialog({ preview, busy, close, runAction }: { preview: AccountingFactoExcelPreview; busy: string; close: () => void; runAction: ActionRunner }) {
  const [confirmationError, setConfirmationError] = useState("");
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [page, setPage] = useState(0);
  const previewOnly = preview.summary.preview_only === true
    || preview.batch.summary?.preview_only === true
    || preview.summary.source_format === "facto_generic_documents_v1"
    || preview.rows.some((row) => row.data.source_format === "facto_generic_documents_v1");
  const columns = factoPreviewColumns(preview.profile);
  const checks = preview.profile === "facto_checks_banco_estado";
  const blockingErrors = (checks || preview.profile === "facto_unpaid_documents") && Number(preview.summary.errors) > 0;
  const invalidRows = preview.rows.filter((row) => row.errors.length > 0);
  const visibleRows = onlyErrors ? invalidRows : preview.rows;
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / 50));
  const currentPage = Math.min(page, pageCount - 1);
  const incompletePreview = preview.rows.length !== preview.summary.total;
  async function confirm() {
    if (previewOnly || incompletePreview || busy || blockingErrors) return;
    setConfirmationError("");
    const completed = await runAction("confirm-facto-excel", async () => {
      try { return await confirmAccountingFactoExcel(preview.batch.id); }
      catch (caught) {
        setConfirmationError(caught instanceof Error ? caught.message : "No se pudo aplicar el archivo. La confirmación sigue pendiente.");
        throw caught;
      }
    }, checks ? "Cartera de cheques actualizada. Sin generar pagos, movimientos bancarios ni asientos." : "Archivo Facto respaldado e integrado sin duplicar documentos ni pagos.");
    if (completed) close();
  }
  return <div className="accounting-modal-backdrop"><section className="accounting-modal wide accounting-facto-excel-preview" role="dialog" aria-modal="true" aria-label="Revisar Excel Facto">
    <div className="accounting-modal-heading"><div><p>Revisión del respaldo</p><h2>{previewOnly ? "Listado general Facto · solo previsualización" : factoProfileLabel(preview.profile)}</h2><span>{preview.batch.file_name}</span></div><button className="icon-button" aria-label="Cerrar" disabled={Boolean(busy)} type="button" onClick={close}><X /></button></div>
    {confirmationError ? <div className="accounting-local-error" role="alert">{confirmationError}</div> : null}
    {incompletePreview ? <div className="accounting-local-error" role="alert">La previsualización está incompleta: {preview.rows.length} de {preview.summary.total} filas. Cierra y vuelve a abrir la revisión antes de confirmar.</div> : null}
    {Number(preview.summary.errors) > 0 ? <div className="accounting-import-errors" role="alert"><strong>{preview.summary.errors} {preview.summary.errors === 1 ? "fila requiere" : "filas requieren"} corrección. {blockingErrors ? "Este archivo no se puede aplicar." : "Las filas con errores no se aplicarán."}</strong>
      <ul>{invalidRows.map((row) => <li key={row.row_number}><strong>{row.data.source_sheet ? `${row.data.source_sheet} · fila ${row.data.source_row}` : `Fila ${row.row_number}`} · {checks ? `cheque ${String(row.data.check_number || "sin número")}` : `documento ${String(row.data.document_number || "sin número")}`}</strong>: {row.errors.join(" ")}</li>)}</ul>
    </div> : null}
    <div className="accounting-preview-kpis"><span><strong>{preview.summary.total}</strong>Filas</span><span className="positive"><strong>{checks ? number(preview.summary.checks_new) : preview.summary.new}</strong>{checks ? "Cheques nuevos" : "Nuevas"}</span><span><strong>{checks ? number(preview.summary.checks_update) : preview.summary.duplicates}</strong>{checks ? "Cheques a actualizar" : "Duplicadas"}</span><span className="warning"><strong>{preview.summary.errors}</strong>Con errores</span></div>
    {checks ? <p className="accounting-table-note"><strong>{clp(preview.summary.amount_clp)}</strong> informados en el archivo · {number(preview.summary.checks_total)} cheques identificados. No es saldo bancario disponible.</p> : null}
    {checks && preview.summary.active_rows !== undefined ? <div className="accounting-preview-kpis"><span><strong>{clp(preview.summary.active_amount_clp)}</strong>Activos en este archivo<small>{number(preview.summary.active_rows)} asignaciones, incluidas filas con errores</small></span><span><strong>{clp(preview.summary.inactive_amount_clp)}</strong>Inactivos en este archivo<small>{number(preview.summary.inactive_rows)} asignaciones · cobro bancario no acreditado</small></span></div> : null}
    {previewOnly ? <div className="accounting-review-note" role="status"><ShieldCheck size={16} /><span>Solo lectura: no se aplicarán registros ni se cerrarán documentos ausentes. Los saldos son informados por el archivo, no una cartera completa. Total Impuestos se conserva como agregado sin desglose de IVA.</span></div> : null}
    {previewOnly ? <p className="accounting-table-note">Pendiente de acreditar el reporte completo de Documentos Impagos y contrastar cada documento con su original.</p> : null}
    {preview.summary.source_format === "facto_verified_unpaid_documents_v1" ? <div className="accounting-review-note" role="status"><ShieldCheck size={16} /><span>{number(preview.summary.source_verified_documents)} documentos contrastados con sus originales: identidad, fecha, moneda e importes. Solo saldos informados; sin modificar impuestos, bancos ni asientos.</span></div> : null}
    {preview.warnings.map((warning) => <div className="accounting-review-note" key={warning}><AlertTriangle size={16} />{warning}</div>)}
    {preview.profile === "facto_unpaid_documents" ? <>
      <div className="accounting-preview-kpis"><span><strong>{clp(preview.summary.receivables_total_clp)}</strong>Saldo por cobrar CLP<small>{number(preview.summary.receivables_documents)} documentos emitidos{previewOnly ? " · solo informado" : ""}</small></span><span><strong>{clp(preview.summary.payables_total_clp)}</strong>Saldo por pagar CLP<small>{number(preview.summary.payables_documents)} documentos recibidos{previewOnly ? " · solo informado" : ""}</small></span></div>
      {number(preview.summary.adjustment_documents) > 0 ? <p className="accounting-table-note">{number(preview.summary.adjustment_documents)} notas de crédito: respaldo documental, no deuda adicional.</p> : null}
    </> : null}
    {invalidRows.length > 0 ? <label className="accounting-check"><input type="checkbox" checked={onlyErrors} onChange={(event) => { setOnlyErrors(event.target.checked); setPage(0); }} /> Solo filas con errores</label> : null}
    <Table headers={["Fila", ...columns.headers, "Validación"]}>{visibleRows.slice(currentPage * 50, (currentPage + 1) * 50).map((row) => <tr key={`${row.row_number}-${row.fingerprint}`}><td data-label="Fila">{row.data.source_sheet ? `${row.data.source_sheet} · ${row.data.source_row}` : row.row_number}</td>{columns.values(row.data).map((cell, index) => <td data-label={columns.headers[index]} key={`${row.fingerprint}-${columns.headers[index]}`}>{cell}</td>)}<td data-label="Validación"><Status value={row.errors.length ? row.errors.join(" ") : row.data.accounting_review_required ? "Saldo verificado; revisar desglose" : "Correcto"} tone={row.errors.length ? "danger" : row.data.accounting_review_required ? "review" : "success"} /></td></tr>)}</Table>
    {pageCount > 1 ? <div className="accounting-preview-pagination"><button className="ghost-button" aria-label="Página anterior" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ArrowRight style={{ transform: "rotate(180deg)" }} size={16} /></button><span>Página {currentPage + 1} de {pageCount} · {visibleRows.length} filas</span><button className="ghost-button" aria-label="Página siguiente" disabled={currentPage + 1 === pageCount} onClick={() => setPage(currentPage + 1)}><ArrowRight size={16} /></button></div> : null}
    <div className="accounting-modal-actions"><button className="ghost-button" disabled={Boolean(busy)} type="button" onClick={close}>{previewOnly ? "Cerrar" : "Cancelar"}</button>{!previewOnly ? <button className="primary-button" disabled={Boolean(busy) || incompletePreview || Number(preview.summary.new) === 0 || blockingErrors} type="button" onClick={() => void confirm()}>{busy === "confirm-facto-excel" ? "Integrando…" : checks ? "Confirmar y actualizar cheques" : `Confirmar ${preview.summary.new} registros`}</button> : null}</div>
  </section></div>;
}

function BankImportView({ data, busy, runAction }: ActionViewProps) {
  const [file, setFile] = useState<File | null>(null);
  const [profile, setProfile] = useState<"auto" | "scotiabank" | "banco_estado" | "mercado_pago">("auto");
  const [preview, setPreview] = useState<AccountingImportPreview | null>(null);
  const [localError, setLocalError] = useState("");
  const bankReality = data.bankReality || {
    asOf: null,
    basis: "ledger" as const,
    availableClp: data.summary.bank_clp,
    availableUsdClp: data.summary.bank_usd_clp,
    ledgerClp: data.summary.bank_clp,
    varianceClp: 0,
    accounts: [],
  };
  const firstReality = bankReality.accounts[0];
  const [balanceAccountId, setBalanceAccountId] = useState(firstReality?.bankAccountId || "");
  const [balanceValue, setBalanceValue] = useState(bankControlValue(firstReality?.verifiedBalance));
  const [balanceRate, setBalanceRate] = useState(bankControlValue(firstReality?.exchangeRate));
  const [balanceError, setBalanceError] = useState("");
  const [balanceDirty, setBalanceDirty] = useState(false);
  const [balanceDate, setBalanceDate] = useState(today());
  const [balanceSource, setBalanceSource] = useState("Saldo confirmado por tesorería");
  const selectedReality = bankReality.accounts.find((account) => account.bankAccountId === balanceAccountId) || firstReality;
  useEffect(() => {
    if (balanceDirty || !selectedReality) return;
    setBalanceAccountId(selectedReality.bankAccountId);
    setBalanceValue(bankControlValue(selectedReality.verifiedBalance));
    setBalanceRate(bankControlValue(selectedReality.exchangeRate));
  }, [balanceDirty, selectedReality?.bankAccountId, selectedReality?.verifiedBalance, selectedReality?.exchangeRate]);
  async function prepare() {
    if (!file) return;
    setLocalError("");
    try {
      const storagePath = await uploadAccountingEvidence(data.entity.id, file);
      setPreview(await previewAccountingImport({ entityId: data.entity.id, profile, storagePath, fileName: file.name }));
    } catch (caught) { setLocalError(caught instanceof Error ? caught.message : "No se pudo analizar la cartola."); }
  }
  function selectBalanceAccount(accountId: string) {
    const selected = bankReality.accounts.find((account) => account.bankAccountId === accountId);
    setBalanceAccountId(accountId);
    setBalanceValue(bankControlValue(selected?.verifiedBalance));
    setBalanceRate(bankControlValue(selected?.exchangeRate));
    setBalanceError("");
    setBalanceDirty(false);
  }
  async function saveVerifiedBalance() {
    if (!selectedReality) return;
    const balance = parseBankControlNumber(balanceValue);
    const exchangeRate = selectedReality.currency === "CLP" ? 1 : parseBankControlNumber(balanceRate);
    if (!Number.isFinite(balance) || balance < 0) {
      setBalanceError("Ingresa un saldo disponible válido, igual o mayor que cero.");
      return;
    }
    if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
      setBalanceError(`Ingresa el tipo de cambio ${selectedReality.currency}/CLP.`);
      return;
    }
    setBalanceError("");
    const confirmed = await runAction("bank-balance", () => confirmAccountingBankBalance({
      entityId: data.entity.id,
      bankAccountId: selectedReality.bankAccountId,
      asOfDate: balanceDate,
      balance,
      exchangeRate,
      sourceReference: balanceSource,
      notes: "Saldo de control de tesorería; no crea ingresos, gastos ni asientos contables.",
    }), "Saldo bancario verificado y comparado con el Libro Mayor.");
    if (confirmed) setBalanceDirty(false);
  }
  const bankBatches = data.batches.filter((batch) => ["SCOTIABANK", "BANCO_ESTADO", "MERCADO_PAGO"].includes(batch.source_type));
  return <div className="accounting-view-stack">
    {data.profile.permissions.includes("config") ? <MercadoPagoConnectionPanel entityId={data.entity.id} onImported={() => { void runAction("mp-import-refresh", async () => undefined, "Movimientos Mercado Pago registrados sin conciliacion automatica."); }} /> : null}
    <section className="panel accounting-bank-reality">
      <div className="accounting-panel-heading"><div><p>Control de tesorería</p><h2>Saldos verificados y Libro Mayor</h2><span>El saldo disponible se muestra como realidad bancaria. La diferencia contable permanece visible hasta importar y clasificar todos los movimientos.</span></div><strong>{clp(bankReality.availableClp)}</strong></div>
      <div className="accounting-bank-reality-grid">{bankReality.accounts.map((account) => <article key={account.key}>
        <div className="accounting-bank-reality-title"><Landmark size={18} /><div><strong>{account.institution} · {account.currency}</strong><span>{account.accountNumberMasked}</span></div><Status value={account.basis === "verified" ? "Verificado" : account.basis === "statement" ? "Cartola" : "Libro"} tone={account.basis === "ledger" ? "review" : "success"} /></div>
        <dl><div><dt>Disponible confirmado</dt><dd>{account.verifiedBalance === null ? "Sin confirmar" : account.currency === "CLP" ? clp(account.verifiedBalance) : currencyMoney(account.verifiedBalance, account.currency)}</dd></div><div><dt>Saldo Libro Mayor</dt><dd>{clp(account.ledgerBalanceClp)}</dd></div><div><dt>Diferencia por canalizar</dt><dd className={Math.abs(account.differenceClp) >= 0.5 ? "review" : "ok"}>{account.verifiedBalance === null ? "Por verificar" : clp(account.differenceClp)}</dd></div></dl>
        <small>{account.verifiedAt ? `Al ${date(account.verifiedAt)} · ${account.verifiedSource}` : "Sin saldo externo verificado"}</small>
        {account.balanceWarning ? <p className="accounting-local-error"><AlertTriangle size={16} />{account.balanceWarning}</p> : null}
      </article>)}</div>
      {data.profile.permissions.includes("post") && selectedReality ? <>
        <div className="accounting-bank-balance-form">
          <label>Cuenta<select value={balanceAccountId} onChange={(event) => selectBalanceAccount(event.target.value)}>{bankReality.accounts.map((account) => <option key={account.key} value={account.bankAccountId}>{account.institution} · {account.currency} · {account.accountNumberMasked}</option>)}</select></label>
          <label>Saldo disponible ({selectedReality.currency})<input inputMode="decimal" value={balanceValue} onChange={(event) => { setBalanceValue(event.target.value); setBalanceDirty(true); }} /></label>
          {selectedReality.currency !== "CLP" ? <label>Tipo de cambio {selectedReality.currency}/CLP<input inputMode="decimal" value={balanceRate} onChange={(event) => { setBalanceRate(event.target.value); setBalanceDirty(true); }} /></label> : null}
          <label>Fecha de confirmación<input max={today()} type="date" value={balanceDate} onChange={(event) => setBalanceDate(event.target.value)} /></label>
          <label>Respaldo<input value={balanceSource} onChange={(event) => setBalanceSource(event.target.value)} /></label>
          <button className="primary-button" disabled={busy === "bank-balance" || !balanceDate || !balanceValue.trim()} type="button" onClick={() => void saveVerifiedBalance()}><ClipboardCheck size={17} /> {busy === "bank-balance" ? "Guardando…" : "Confirmar saldo"}</button>
        </div>
        {balanceError ? <p className="accounting-local-error" role="alert"><AlertTriangle size={16} />{balanceError}</p> : null}
      </> : null}
    </section>
    <div className="accounting-bank-layout">
    <section className="panel accounting-import-card">
      <div className="accounting-panel-heading">
        <div>
          <p>Evidencia bancaria original</p>
          <h2>Importar cartola real</h2>
          <span>Scotiabank, BancoEstado y Mercado Pago tienen lectores independientes. Los movimientos de caja Facto se cargan en Fuentes.</span>
        </div>
        <Upload size={24} />
      </div>
      <label>Institución / formato
        <select value={profile} onChange={(event) => setProfile(event.target.value as typeof profile)}>
          <option value="auto">Detectar automáticamente</option>
          <option value="scotiabank">Scotiabank</option>
          <option value="banco_estado">BancoEstado</option>
          <option value="mercado_pago">Mercado Pago</option>
        </select>
      </label>
      <label className="accounting-file-drop">
        <FileSpreadsheet size={30} />
        <strong>{file?.name || "Selecciona una cartola Excel"}</strong>
        <span>XLS, XLSX o CSV · se conserva el original</span>
        <input accept=".xls,.xlsx,.csv" type="file" onChange={(event) => setFile(event.target.files?.[0] || null)} />
      </label>
      {localError ? <div className="accounting-local-error"><AlertTriangle size={16} />{localError}</div> : null}
      <button className="primary-button" disabled={!file || Boolean(busy)} type="button" onClick={() => void prepare()}><Search size={17} /> Previsualizar y validar</button>
    </section>

    <section className="panel accounting-import-history accounting-bank-history">
      <div className="accounting-panel-heading">
        <div><p>Auditoría bancaria</p><h2>Cartolas importadas</h2></div>
      </div>
      {bankBatches.length ? <div className="accounting-history-list">{bankBatches.map((batch) => <article key={batch.id}>
        <FileSpreadsheet className="accounting-history-icon" size={18} />
        <div className="accounting-history-main">
          <strong title={batch.file_name}>{batch.file_name}</strong>
          <span>{humanize(batch.source_type)} · {dateTime(batch.created_at)}</span>
        </div>
        <small>{batch.new_count} nuevos · {batch.duplicate_count} duplicados</small>
        <div className="accounting-history-actions">
          <Status value={humanize(batch.status)} tone={batch.status === "imported" ? "success" : batch.status === "failed" ? "danger" : "review"} />
          {batch.storage_path ? <button aria-label={`Descargar ${batch.file_name}`} className="icon-button" title="Descargar cartola original" type="button" onClick={() => void runAction(`download-${batch.id}`, () => downloadAccountingEvidence(batch.storage_path!, batch.file_name), "Cartola descargada.")}><Download size={16} /></button> : null}
        </div>
      </article>)}</div> : <Empty icon={FileSpreadsheet} text="Aún no hay cartolas bancarias importadas." />}
    </section>
    {preview ? <ImportPreviewDialog preview={preview} busy={busy} close={() => setPreview(null)} runAction={runAction} /> : null}
    </div>
  </div>;
}

function ImportPreviewDialog({ preview, busy, close, runAction }: { preview: AccountingImportPreview; busy: string; close: () => void; runAction: ActionRunner }) {
  const foreignCurrency = preview.bankAccount.currency !== "CLP";
  const suggestedRate = number(preview.suggestedExchangeRate?.rate);
  const [exchangeRate, setExchangeRate] = useState(suggestedRate > 0 ? String(suggestedRate) : "");
  const parsedRate = parseLocalizedNumber(exchangeRate);
  const validRate = !foreignCurrency || parsedRate > 0;
  const sampleAmount = Math.abs(preview.rows.find((row) => row.amount !== 0)?.amount || 0);
  async function confirm() {
    const completed = await runAction(
      "confirm-import",
      () => confirmAccountingImport(preview.batch.id, foreignCurrency ? parsedRate : undefined),
      "Cartola importada sin duplicar movimientos existentes.",
    );
    if (completed) close();
  }
  return <div className="accounting-modal-backdrop"><section className="accounting-modal wide"><div className="accounting-modal-heading"><div><p>Revisión obligatoria</p><h2>Previsualizar cartola</h2><span>{preview.batch.file_name} · cuenta {preview.bankAccount.currency}</span></div><button aria-label="Cerrar" className="icon-button" type="button" onClick={close}><X /></button></div><div className="accounting-preview-kpis"><span><strong>{preview.summary.total}</strong>Total</span><span className="positive"><strong>{preview.summary.new}</strong>Nuevos</span><span><strong>{preview.summary.duplicates}</strong>Duplicados</span><span className="warning"><strong>{preview.summary.errors}</strong>Errores</span></div>{foreignCurrency ? <div className="accounting-currency-conversion"><div><strong>Cartola detectada en {preview.bankAccount.currency}</strong><span>Se conservará el monto original y se guardará su equivalente contable en CLP.</span></div><label className="accounting-rate-field"><span>Tipo de cambio {preview.bankAccount.currency}/CLP</span><input aria-invalid={!validRate} inputMode="decimal" placeholder="Ej.: 990,50" required type="text" value={exchangeRate} onChange={(event) => setExchangeRate(event.target.value)} /><small>{preview.suggestedExchangeRate ? `Sugerido: ${money(preview.suggestedExchangeRate.rate)} · ${date(preview.suggestedExchangeRate.rate_date)} · ${preview.suggestedExchangeRate.source}` : "Ingresa el tipo de cambio contable aplicable a esta cartola."}</small>{validRate && sampleAmount > 0 ? <small>Referencia: {currencyMoney(sampleAmount, preview.bankAccount.currency)} = {clp(sampleAmount * parsedRate)}</small> : null}</label></div> : null}<Table headers={["Fila", "Fecha", "Descripción", "Referencia", "Cargo", "Abono", "Saldo", "Validación"]}>{preview.rows.slice(0, 100).map((row) => <tr key={`${row.row_number}-${row.fingerprint}`}><td data-label="Fila">{row.row_number}</td><td data-label="Fecha">{date(row.transaction_date)}</td><td data-label="Descripción">{row.description}</td><td data-label="Referencia">{row.operation_number || row.reference || "—"}</td><td data-label="Cargo">{currencyMoney(row.debit, row.currency)}</td><td data-label="Abono">{currencyMoney(row.credit, row.currency)}</td><td data-label="Saldo">{row.balance === null ? "—" : currencyMoney(row.balance, row.currency)}</td><td data-label="Validación"><Status value={row.status === "duplicate" ? "Duplicado" : row.errors.length ? row.errors.join(", ") : "Nuevo"} tone={row.status === "duplicate" ? "neutral" : row.errors.length ? "danger" : "success"} /></td></tr>)}</Table><div className="accounting-modal-actions"><button className="ghost-button" type="button" onClick={close}>Cancelar</button><button className="primary-button" disabled={Boolean(busy) || preview.summary.total === 0 || preview.summary.errors > 0 || !validRate} type="button" onClick={() => void confirm()}>{busy === "confirm-import" ? "Importando y canalizando…" : preview.summary.new === 0 ? "Aplicar cartola sin duplicar movimientos" : `Importar y canalizar ${preview.summary.new}`}</button></div></section></div>;
}

function ReconciliationView({ data, busy, runAction }: ActionViewProps) {
  const [params] = useSearchParams();
  const exactUnmatched = params.get("status") === "unmatched";
  const unmatched = data.bankTransactions.filter((row) => exactUnmatched ? row.reconciliation_status === "unmatched" : row.reconciliation_status !== "matched" && row.reconciliation_status !== "ignored");
  const [selected, setSelected] = useState<AccountingBankTransaction | null>(null);
  const [proposal, setProposal] = useState<AccountingReconciliationProposal | null>(null);
  const [allocations, setAllocations] = useState<Record<string, string>>({});
  const [candidateBusy, setCandidateBusy] = useState(false);
  const [localError, setLocalError] = useState("");
  const reviewTransaction = params.get("transaction");
  const [movementQuery, setMovementQuery] = useState("");
  const [from, setFrom] = useState(exactUnmatched ? "" : "2026-01-01");
  const [to, setTo] = useState(exactUnmatched ? "" : today());
  const [movementSort, setMovementSort] = useState<ReconciliationMovementSort>("date-desc");
  const [candidateQuery, setCandidateQuery] = useState("");
  const [candidateSort, setCandidateSort] = useState<ReconciliationDocumentSort>("relevance");
  const [payrollConfirming, setPayrollConfirming] = useState(false);
  const [note, setNote] = useState("");
  const [exactResult, setExactResult] = useState<AccountingExactReconciliationRunResult | null>(null);
  const proposalRequest = useRef(0);
  const invalidMovementRange = Boolean(from && to && from > to);
  const filteredTransactions = invalidMovementRange ? [] : filterAndSortReconciliationTransactions(reviewTransaction
    ? unmatched.filter(row => row.id === reviewTransaction) : unmatched, {
    query: movementQuery,
    from,
    to,
    sort: movementSort,
  });
  const candidates = proposal?.candidates || [];
  const visibleCandidates = proposal && selected ? reconciliationDocumentCandidates({
    proposalCandidates: candidates,
    transaction: proposal.transaction,
    receivables: data.receivables,
    payables: data.payables,
    incoming: selected.amount_clp > 0,
    query: candidateQuery,
    remainingAmount: proposal.remainingAmount,
    sort: candidateSort,
  }) : [];
  const candidateDocuments = new Map<string, AccountingReceivable | AccountingPayable>(
    (selected?.amount_clp || 0) > 0
      ? data.receivables.map((document) => [document.id, document] as const)
      : data.payables.map((document) => [document.id, document] as const),
  );
  const selectedTotal = Object.values(allocations).reduce((sum, value) => sum + Math.max(0, parseLocalizedNumber(value)), 0);
  const remainingAmount = proposal?.remainingAmount || 0;
  const allocationErrors = Object.entries(allocations).some(([targetId, value]) => {
    const document = candidateDocuments.get(targetId);
    const amount = parseLocalizedNumber(value);
    if (document?.status === "paid" && amount > 0) {
      return amount !== remainingAmount || selectedTotal !== amount
        || !visibleCandidates.some((candidate) => candidate.targetId === targetId);
    }
    return amount > number(document?.balance_clp) + 0.5;
  });
  const invalidTotal = selectedTotal > remainingAmount + 0.5;
  const payrollEmployee = selected && selected.amount_clp < 0 ? identifyPayrollEmployee(selected.description) : null;
  const postedPayrollDuplicate = selected ? matchingPostedPayrollDuplicate(selected, data.bankTransactions) : null;
  const payrollLock = selected ? payrollClassificationLock(selected) || (postedPayrollDuplicate
    ? `Posible duplicado: ya existe una transferencia igual del ${date(postedPayrollDuplicate.transaction_date)} contabilizada como sueldo.`
    : null) : null;
  const canPostPayroll = data.profile.permissions.includes("post");
  const depositChecks = selected && Number(selected.amount_clp) > 0 && data.checkPortfolio?.verified
    ? reportedChecks(data).filter(check => ["portfolio", "deposited"].includes(check.status) &&
        check.bank_evidence_status === "pending" && checkDepositCandidates([selected], check, "", today()).length)
    : [];
  const checkConflict = depositChecks.some(check => data.receivables.some(row =>
    parseLocalizedNumber(allocations[row.id] || "") > 0 && checkInvoiceNumbers(check).split(", ").includes(row.document_number)));

  function applySuggestedPlan(nextProposal: AccountingReconciliationProposal) {
    const next: Record<string, string> = {};
    for (const link of nextProposal.suggestedPlan?.links || []) next[link.targetId] = String(Math.round(link.amount));
    setAllocations(next);
  }

  async function propose(transaction: AccountingBankTransaction) {
    const requestId = proposalRequest.current + 1;
    proposalRequest.current = requestId;
    setSelected(transaction);
    setCandidateBusy(true);
    setLocalError("");
    setCandidateQuery("");
    setCandidateSort("relevance");
    setPayrollConfirming(false);
    setNote("");
    setProposal(null);
    setAllocations({});
    try {
      const nextProposal = await proposeAccountingReconciliation(transaction.id);
      if (requestId !== proposalRequest.current) return;
      setProposal(nextProposal);
      if (transaction.id === reviewTransaction && params.get("folio")) {
        setCandidateQuery(params.get("folio") || "");
      } else applySuggestedPlan(nextProposal);
    } catch (caught) {
      if (requestId !== proposalRequest.current) return;
      setLocalError(caught instanceof Error ? caught.message : "No se pudieron calcular coincidencias.");
    } finally {
      if (requestId === proposalRequest.current) setCandidateBusy(false);
    }
  }

  function toggleCandidate(candidate: AccountingReconciliationCandidate, checked: boolean) {
    setAllocations((current) => {
      const next = { ...current };
      if (checked) next[candidate.targetId] = String(Math.round(candidate.suggestedAmount));
      else delete next[candidate.targetId];
      return next;
    });
  }

  async function confirm() {
    if (!selected || !proposal) return;
    const targetType = selected.amount_clp > 0 ? "receivable" : "payable";
    const links = Object.entries(allocations).flatMap(([targetId, value]) => {
      const amount = parseLocalizedNumber(value);
      return amount > 0 && candidateDocuments.has(targetId) ? [{ targetType, targetId, amount }] : [];
    });
    if (!links.length || invalidTotal || allocationErrors || checkConflict) return;
    const completed = await runAction(
      "reconcile",
      () => confirmAccountingReconciliation({ transactionId: selected.id, links, note }),
      targetType === "receivable" ? "Cobro vinculado. Revisa su asiento en Por cobrar."
        : links.length > 1 ? "Pago distribuido y saldos actualizados." : "Movimiento conciliado y saldo actualizado.",
    );
    if (completed) {
      setProposal(null);
      setAllocations({});
      setSelected(null);
      setNote("");
    }
  }

  async function confirmPayroll() {
    if (!selected || !payrollEmployee || payrollLock) return;
    const completed = await runAction(
      "payroll",
      () => classifyAccountingPayrollTransaction({
        transactionId: selected.id,
        employeeKey: payrollEmployee.key,
        note: `Remuneración confirmada desde conciliación bancaria para ${payrollEmployee.name}.`,
      }),
      `Transferencia a ${payrollEmployee.name} clasificada y contabilizada como remuneración.`,
    );
    if (completed) {
      setProposal(null);
      setAllocations({});
      setSelected(null);
      setPayrollConfirming(false);
    }
  }

  async function reconcileExactMatches() {
    if (invalidMovementRange || !from || !to) return;
    await runAction(
      "exact-reconcile",
      async () => {
        const result = await runExactAccountingReconciliations({ entityId: data.entity.id, from, to });
        setExactResult(result);
        return result;
      },
      "Detección automática terminada. Solo se conciliaron coincidencias exactas revalidadas.",
    );
  }

  return <div className="accounting-view-stack">
    <div className="accounting-reconcile-layout">
    <section className="panel accounting-reconcile-movements">
      <div className="accounting-panel-heading"><div><p>Cartola normalizada</p><h2>{exactUnmatched ? "Movimientos sin conciliar" : "Movimientos pendientes"}</h2>{exactUnmatched && <Link to="/finanzas-contabilidad?view=reconcile">Incluir movimientos parcialmente conciliados</Link>}<span>Busca por nombre, RUT, referencia o fecha.</span></div><Status value={`${unmatched.length} pendientes`} tone={unmatched.length ? "review" : "success"} /></div>
      <div className="accounting-reconcile-filters">
        <label className="accounting-reconcile-search"><span>Buscar movimiento</span><input placeholder="Nombre, RUT o referencia" type="search" value={movementQuery} onChange={(event) => setMovementQuery(event.target.value)} /></label>
        <div className="accounting-reconcile-date-range"><label><span>Desde</span><input max={to || today()} type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label><span>Hasta</span><input min={from || undefined} max={today()} type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label></div>
        <label className="accounting-reconcile-sort"><span>Orden</span><select value={movementSort} onChange={(event) => setMovementSort(event.target.value as ReconciliationMovementSort)}><option value="date-desc">Más recientes</option><option value="date-asc">Más antiguos</option><option value="name-asc">Nombre A–Z</option><option value="name-desc">Nombre Z–A</option><option value="amount-desc">Mayor monto</option></select></label>
        <button className="icon-button accounting-filter-reset" aria-label="Restablecer filtros" title="Restablecer filtros" type="button" onClick={() => { setMovementQuery(""); setFrom("2026-01-01"); setTo(today()); setMovementSort("date-desc"); setExactResult(null); }}><X size={17} /></button>
      </div>
      {invalidMovementRange ? <div className="accounting-local-error">La fecha inicial no puede ser posterior a la fecha final.</div> : null}
      <div className="accounting-reconcile-auto-action"><button className="primary-button" disabled={Boolean(busy) || invalidMovementRange || !from || !to} type="button" onClick={() => void reconcileExactMatches()}><ScanSearch className={busy === "exact-reconcile" ? "spin" : ""} size={17} />{busy === "exact-reconcile" ? "Detectando…" : "Detección automática"}</button><small>Conciliar coincidencias exactas: exige monto e identidad inequívoca; lo dudoso queda pendiente.</small></div>
      {exactResult ? <div className="accounting-exact-summary"><strong>{exactResult.confirmed} conciliación(es) exacta(s) confirmadas</strong><span>{exactResult.untouched + exactResult.skipped} movimientos quedaron para revisión · {exactResult.reviewed} revisados</span>{exactResult.errors.length ? <small>{exactResult.errors.length} coincidencia(s) cambiaron durante la revisión y no se aplicaron.</small> : null}</div> : null}
      {reviewTransaction && <Link to="?view=reconcile">Ver todos los movimientos</Link>}
      <small className="accounting-filter-count">Mostrando {filteredTransactions.length} de {unmatched.length} pendientes.</small>
      {filteredTransactions.length ? <div className="accounting-transaction-list">{filteredTransactions.map((row) => { const employee = row.amount_clp < 0 ? identifyPayrollEmployee(row.description) : null; const duplicate = employee ? matchingPostedPayrollDuplicate(row, data.bankTransactions) : null; return <button className={selected?.id === row.id ? "active" : ""} key={row.id} type="button" onClick={() => void propose(row)}><span>{date(row.transaction_date)} {row.reconciliation_status === "partial" ? "· Parcial" : ""}</span><strong>{row.description}</strong><small>{row.reference || row.operation_number || "Sin referencia"}</small>{employee ? <small className={`accounting-payroll-hint ${duplicate ? "duplicate" : ""}`}>{duplicate ? "Posible duplicado ya contabilizado" : `Posible sueldo · ${employee.name}`}</small> : null}<b className={row.amount_clp >= 0 ? "positive" : "negative"}>{clp(row.amount_clp)}</b></button>; })}</div> : <Empty icon={unmatched.length ? Search : CheckCircle2} text={unmatched.length ? "No hay movimientos que coincidan con los filtros." : "Todos los movimientos visibles están conciliados."} />}
    </section>

    <section className="panel accounting-reconcile-candidates">
      <div className="accounting-panel-heading"><div><p>Propuesta auditable</p><h2>Asignar documentos</h2><span>Permite pagos parciales, varias facturas por pago y varios abonos por factura.</span></div></div>
      {localError ? <div className="accounting-local-error">{localError}</div> : null}
      {candidateBusy ? <Empty icon={LoaderCircle} text="Comparando RUT, nombre, fecha, folio y monto…" spinning /> : null}
      {!candidateBusy && !selected ? <Empty icon={Search} text="Selecciona un movimiento bancario para buscar coincidencias." /> : null}
      {depositChecks.length > 0 && <div className="check-posting-preview">
        <strong>Posible depósito de cheque · pendiente de comprobante</strong>
        {depositChecks.map(check => <Link key={check.id} to={`/finanzas-contabilidad?view=checks&status=${check.status}&cheque=${encodeURIComponent(check.check_number)}`}>
          Revisar cheque {check.check_number} · Factura {checkInvoiceNumbers(check)} · {check.customer_name}
        </Link>)}
        {checkConflict && <span role="alert">No corresponde abonar dos veces la misma factura.</span>}
      </div>}
      {!candidateBusy && proposal ? <>
        <div className="accounting-allocation-summary">
          <div><span>Movimiento</span><strong>{clp(Math.abs(number(selected?.amount_clp)))}</strong></div>
          <div><span>Ya conciliado</span><strong>{clp(proposal.allocatedAmount)}</strong></div>
          <div><span>Disponible</span><strong>{clp(proposal.remainingAmount)}</strong></div>
          <div className={invalidTotal ? "invalid" : ""}><span>Asignado ahora</span><strong>{clp(selectedTotal)}</strong></div>
          <div><span>Restará</span><strong>{clp(Math.max(proposal.remainingAmount - selectedTotal, 0))}</strong></div>
        </div>
        {payrollEmployee ? <div className={`accounting-payroll-assignment ${payrollLock ? "locked" : ""}`}>
          <div><BadgeDollarSign size={22} /><div><strong>Posible remuneración · {payrollEmployee.name}</strong><span>{payrollEmployee.taxId} · {clp(Math.abs(selected?.amount_clp || 0))}</span><small>{payrollLock || "Clasifica el egreso completo con trazabilidad. Si existe remuneración devengada, primero rebaja esa obligación y evita duplicar el gasto."}</small></div></div>
          {!payrollLock && canPostPayroll && selected?.reconciliation_status === "unmatched" ? (!payrollConfirming
            ? <button className="ghost-button" type="button" onClick={() => setPayrollConfirming(true)}>Asignar a sueldos</button>
            : <div className="accounting-payroll-confirm"><span>Confirma que este egreso corresponde íntegramente a sueldo.</span><button className="ghost-button" type="button" onClick={() => setPayrollConfirming(false)}>Cancelar</button><button className="primary-button" disabled={busy === "payroll"} type="button" onClick={() => void confirmPayroll()}>{busy === "payroll" ? "Contabilizando…" : `Confirmar ${clp(Math.abs(selected.amount_clp))}`}</button></div>) : null}
          {!payrollLock && selected?.reconciliation_status === "partial" ? <small>El movimiento ya tiene una asignación parcial; debe revisarse antes de clasificarlo como sueldo.</small> : null}
        </div> : null}
        {proposal.suggestedPlan ? <div className="accounting-suggested-plan"><div><strong>Sugerencia del motor</strong><span>{proposal.suggestedPlan.explanation}</span></div><button className="ghost-button" type="button" onClick={() => applySuggestedPlan(proposal)}>Usar propuesta</button></div> : null}
        <div className="accounting-candidate-toolbar"><label className="accounting-candidate-search"><span>Buscar en todos los documentos abiertos</span><input placeholder="Cliente, proveedor, RUT o folio" type="search" value={candidateQuery} onChange={(event) => setCandidateQuery(event.target.value)} /></label><label><span>Orden</span><select value={candidateSort} onChange={(event) => setCandidateSort(event.target.value as ReconciliationDocumentSort)}><option value="relevance">Mejor coincidencia</option><option value="date-desc">Emisión reciente</option><option value="date-asc">Emisión antigua</option><option value="name-asc">Nombre A–Z</option></select></label></div>
        <small className="accounting-filter-count">{candidateQuery.trim() ? `${visibleCandidates.length} documento(s) encontrados en cuentas abiertas.` : `${visibleCandidates.length} coincidencia(s) sugeridas por el motor.`}</small>
        {!visibleCandidates.length ? <Empty icon={Search} text={candidateQuery.trim() ? "No hay documentos abiertos que coincidan con el nombre, RUT o folio ingresado." : "No se encontraron documentos suficientemente relacionados. Usa el buscador para revisar todas las cuentas abiertas."} /> : null}
        <div className="accounting-candidate-list">{visibleCandidates.map((candidate) => {
          const document = candidate.candidate;
          const receivable = candidate.targetType === "receivable";
          const name = receivable ? (document as AccountingReceivable).customer_name : (document as AccountingPayable).supplier_name;
          const taxId = receivable ? (document as AccountingReceivable).customer_tax_id : (document as AccountingPayable).supplier_tax_id;
          const checked = parseLocalizedNumber(allocations[candidate.targetId] || "0") > 0;
          const amount = parseLocalizedNumber(allocations[candidate.targetId] || "0");
          const overBalance = amount > number(document.balance_clp) + 0.5;
          return <article className={checked ? "selected" : ""} key={candidate.targetId}>
            <label className="accounting-candidate-check"><input checked={checked} type="checkbox" onChange={(event) => toggleCandidate(candidate, event.target.checked)} /><span className="sr-only">Seleccionar {name}</span></label>
            <div className="accounting-candidate-details">
              <div className="accounting-candidate-heading"><Status value={candidate.evidence.includes("Resultado de búsqueda manual") ? "Búsqueda manual" : confidence(candidate.confidence)} tone={candidate.confidence === "exact" ? "success" : "review"} /><b>{candidate.evidence.includes("Resultado de búsqueda manual") ? "Revisar" : `${Math.round(candidate.score * 100)}%`}</b></div>
              <strong>{name}</strong>
              <span>{taxId || "Sin RUT"} · Documento {document.document_number}</span>
              <span>Emitido {date(document.issued_on)} · vence {date(document.due_on)} · saldo {clp(document.balance_clp)}</span>
              <div className="accounting-match-evidence">{candidate.evidence.map((item) => <small key={item}>{item}</small>)}</div>
            </div>
            <label className={`accounting-allocation-input ${overBalance ? "invalid" : ""}`}><span>Monto a asignar</span><input readOnly={document.status === "paid"} aria-invalid={overBalance} inputMode="numeric" type="text" value={allocations[candidate.targetId] || ""} placeholder={String(Math.round(candidate.suggestedAmount))} onChange={(event) => setAllocations((current) => ({ ...current, [candidate.targetId]: event.target.value }))} /><small>{overBalance ? "Supera el saldo" : document.status === "paid" ? "Monto total" : candidate.signals.amount === "partial" ? "Abono parcial" : "Editable"}</small></label>
          </article>;
        })}</div>
        {(visibleCandidates.length || selectedTotal > 0) ? <div className="accounting-reconcile-confirm">
          <label><span>Nota de conciliación</span><input maxLength={500} placeholder="Opcional" type="text" value={note} onChange={(event) => setNote(event.target.value)} /></label>
          {(invalidTotal || allocationErrors) ? <div className="accounting-local-error">Revisa los montos: no pueden superar el saldo del movimiento ni el saldo de cada documento.</div> : null}
          <button className="primary-button" disabled={busy === "reconcile" || selectedTotal <= 0 || invalidTotal || allocationErrors || checkConflict} type="button" onClick={() => void confirm()}>{busy === "reconcile" ? "Confirmando…" : `Confirmar ${Object.values(allocations).filter((value) => parseLocalizedNumber(value) > 0).length} asignación(es)`}</button>
        </div> : null}
      </> : null}
    </section>
    </div>
  </div>;
}

function ReceivablesView({ data, busy, runAction }: ActionViewProps) {
  const offsets = useInvoiceOffsets(data);
  const [params] = useSearchParams();
  const [showExcel, setShowExcel] = useState(false);
  const factoReceivables = data.factoReceivables;
  const receivablesSuppressed = data.summary.receivables_suppressed === true;
  const [bucket, setBucket] = useState("all");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState(params.get("scope") === "outstanding" ? "" : "2026-01-01");
  const [to, setTo] = useState(params.get("scope") === "outstanding" ? "" : today());
  const [status, setStatus] = useState("facto-open");
  const filtered = data.receivables.filter((row) => {
    const matchesQuery = !query || normalize(`${row.customer_name} ${row.customer_tax_id || ""} ${row.document_number}`).includes(normalize(query));
    const matchesDates = (!from || row.issued_on >= from) && (!to || row.issued_on <= to);
    const operational = operationalReceivableBalance(row);
    const matchesStatus = status === "all"
      || (status === "facto-open" && operational > 0.5)
      || (status === "facto-paid" && row.reported_balance_clp !== null && operational <= 0.5)
      || (status === "bank-pending" && number(row.balance_clp) > 0.5);
    return matchesQuery && matchesDates && matchesStatus && (bucket === "all" || agingBucket(row.due_on) === bucket);
  });
  const total = filtered.reduce((sum, row) => sum + operationalReceivableBalance(row), 0);
  return <div className="accounting-view-stack">
    <div className="accounting-source-actions"><button className="primary-button" type="button" aria-expanded={showExcel} aria-controls="receivables-excel" onClick={() => setShowExcel(!showExcel)}><Upload size={17} /> {showExcel ? "Cerrar carga de Excel" : "Actualizar cartera desde Excel Facto"}</button></div>
    <div id="receivables-excel" hidden={!showExcel}>{showExcel ? <FactoView data={data} busy={busy} runAction={runAction} excelOnly /> : null}</div>
    <ReceivablesReview data={data} busy={busy} runAction={runAction} />
    <section className="panel">
    <div className="accounting-panel-heading">
      <div><p>Cobranza Facto</p><h2>Cuentas por cobrar</h2><span>La cartera operacional de Facto y la conciliación bancaria se mantienen separadas y trazables.</span></div>
      <div className="accounting-receivables-total"><strong>{receivablesSuppressed ? "En revisión" : clp(total)}</strong><small>{receivablesSuppressed ? `Subtotal no utilizable · ${data.summary.receivables_snapshot_rows || 0} filas afectadas por una lectura parcial` : `${filtered.length} documento(s) · corte ${shortDate(factoReceivables?.asOf || data.summary.as_of)}`}</small></div>
    </div>
    <div className="accounting-source-note"><ShieldCheck size={16} /><span>{factoReceivables?.authoritative ? `Facto informa ${clp(factoReceivables.amountClp)} en ${factoReceivables.documentCount} documento(s), con detalle completo y cuadrado.` : factoReceivables?.detailsVerified ? `Facto verificó ${factoReceivables.documentCount} saldo(s) por ${clp(factoReceivables.amountClp)}, pero la cobertura es parcial y no reemplaza la cartera completa.` : "La cartera Facto aún no tiene una foto completa y trazable."} El saldo conciliado con bancos no se sobrescribe.</span></div>
    <div className="accounting-filter-grid">
      <SearchField value={query} onChange={setQuery} placeholder="Cliente, RUT o documento" />
      <label>Emisión desde<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>Emisión hasta<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
      <label>Antigüedad<select value={bucket} onChange={(event) => setBucket(event.target.value)}><option value="all">Todos los vencimientos</option><option value="current">Por vencer</option><option value="1-30">1–30 días</option><option value="31-60">31–60 días</option><option value="61-90">61–90 días</option><option value="91-120">91–120 días</option><option value="120+">Más de 120 días</option></select></label>
      <label>Estado<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="facto-open">Pendientes en Facto</option><option value="facto-paid">Pagadas en Facto</option><option value="bank-pending">Pendientes de conciliación bancaria</option><option value="all">Todos los documentos</option></select></label>
    </div>
    {filtered.length ? <Table headers={["Cliente", "Documento", "Emisión", "Vencimiento", "Original", "Abonos Facto", "Saldo Facto", "Estado"]}>{filtered.map((row) => {
      const reported = row.reported_balance_clp !== null;
      const operational = operationalReceivableBalance(row);
      const statusLabel = !reported ? humanize(row.status) : operational <= 0.5 ? "Pagada en Facto" : number(row.reported_paid_amount_clp) > 0 ? "Pago parcial Facto" : "Pendiente en Facto";
      return <tr key={row.id}><td data-label="Cliente"><strong>{row.customer_name}</strong><small>{row.customer_tax_id || ""}</small></td><td data-label="Documento">{row.document_number}</td><td data-label="Emisión">{date(row.issued_on)}</td><td data-label="Vencimiento">{date(row.due_on)}<small>{agingLabel(row.due_on)}</small></td><td data-label="Original">{clp(row.original_amount_clp)}</td><td data-label="Abonos Facto">{clp(reported ? row.reported_paid_amount_clp : row.paid_amount_clp)}<small>Aplicado en CRM: {clp(row.paid_amount_clp)}</small></td><td data-label="Saldo Facto"><strong>{clp(operational)}</strong><small>Saldo CRM: {clp(row.balance_clp)}</small>{offsets.has(row.id) && <small>{offsets.get(row.id)}</small>}</td><td data-label="Estado"><Status value={statusLabel} tone={reported && operational <= 0.5 ? "success" : agingBucket(row.due_on) === "current" ? "neutral" : "review"} /></td></tr>;
    })}</Table> : <Empty icon={Search} text="No hay cuentas por cobrar que coincidan con los filtros." />}
  </section></div>;
}

function operationalReceivableBalance(row: AccountingReceivable) {
  return number(row.reported_balance_clp ?? row.balance_clp);
}

function PayablesView({ data, busy, runAction }: ActionViewProps) {
  const offsets = useInvoiceOffsets(data);
  const [params] = useSearchParams();
  const [showExcel, setShowExcel] = useState(false);
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState(params.get("scope") === "outstanding" ? "" : "2026-01-01");
  const [to, setTo] = useState(params.get("scope") === "outstanding" ? "" : today());
  const [status, setStatus] = useState("open");
  const batches = new Map(data.batches.map((batch) => [batch.id, batch]));
  const latest = data.batches.filter((batch) => batch.import_profile === "facto_unpaid_documents" && batch.status === "imported" && number(batch.summary.payables_documents) > 0)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  const filtered = data.payables.filter((row) => {
    const balance = number(row.reported_balance_clp ?? row.balance_clp);
    return row.status !== "voided"
      && (!query || normalize(`${row.supplier_name} ${row.supplier_tax_id || ""} ${row.document_number}`).includes(normalize(query)))
      && (!from || row.issued_on >= from) && (!to || row.issued_on <= to)
      && (status === "all" || (status === "open" && balance > 0.5) || (status === "paid" && balance <= 0.5)
        || (status === "partial" && balance > 0.5 && number(row.reported_paid_amount_clp ?? row.paid_amount_clp) > 0)
        || (status === "overdue" && balance > 0.5 && row.due_on && row.due_on < today()));
  }).sort((a, b) => b.issued_on.localeCompare(a.issued_on) || a.supplier_name.localeCompare(b.supplier_name, "es") || a.document_number.localeCompare(b.document_number, "es", { numeric: true }));
  return <div className="accounting-view-stack accounting-payables-view">
    <div className="accounting-source-actions"><button className="primary-button" type="button" aria-expanded={showExcel} aria-controls="payables-excel" onClick={() => setShowExcel(!showExcel)}><Upload size={17} />{showExcel ? "Cerrar carga de Excel" : "Actualizar por cobrar y por pagar desde Excel Facto"}</button></div>
    <div id="payables-excel" hidden={!showExcel}>{showExcel ? <FactoView data={data} busy={busy} runAction={runAction} excelOnly /> : null}</div>
    <section className="panel">
      <div className="accounting-panel-heading"><div><p>Obligaciones</p><h2>Cuentas por pagar</h2><span>Facturas de proveedores y abonos informados por Facto.</span></div><div className="accounting-receivables-total"><strong>{clp(filtered.reduce((sum, row) => sum + number(row.reported_balance_clp ?? row.balance_clp), 0))}</strong><small>{filtered.length} documentos en la vista</small></div></div>
      <div className="accounting-source-note"><ShieldCheck size={16} /><span>{latest ? <><strong>Último Excel: {latest.file_name}</strong><br />Corte {date(String(latest.summary.coverage_to || ""))} · cargado {dateTime(latest.created_at)}<br />{number(latest.summary.payables_documents)} facturas por pagar · {clp(latest.summary.payables_total_clp)}</> : "Sin respaldo Excel de proveedores confirmado."}<br />Los abonos Facto no modifican los pagos conciliados con bancos.</span></div>
      <div className="accounting-filter-grid"><SearchField value={query} onChange={setQuery} placeholder="Proveedor, RUT o documento" /><label>Emisión desde<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label>Emisión hasta<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label><label>Estado<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="open">Pendientes de pago</option><option value="partial">Pago parcial</option><option value="paid">Pagadas</option><option value="overdue">Vencidas</option><option value="all">Todos</option></select></label></div>
      {from && to && from > to ? <div className="accounting-local-error">La fecha desde no puede ser posterior a hasta.</div> : null}
      {filtered.length ? <Table headers={["Proveedor", "Documento", "Emisión", "Vencimiento", "Original", "Abonos Facto", "Saldo operativo", "Estado y respaldo"]}>{filtered.map((row) => {
        const reported = row.reported_balance_clp !== null;
        const balance = number(row.reported_balance_clp ?? row.balance_clp);
        const batch = row.reported_source_batch_id ? batches.get(row.reported_source_batch_id) : null;
        const evidence = batch?.storage_path ? batch : null;
        const state = balance <= 0.5 ? "Pagada" : number(row.reported_paid_amount_clp ?? row.paid_amount_clp) > 0 ? "Pago parcial" : "Pendiente";
        return <tr key={row.id}><td data-label="Proveedor"><strong>{row.supplier_name}</strong><small>{row.supplier_tax_id || ""}</small></td><td data-label="Documento">{row.document_number}</td><td data-label="Emisión">{date(row.issued_on)}</td><td data-label="Vencimiento">{date(row.due_on)}<small>{agingLabel(row.due_on)}</small></td><td data-label="Original">{clp(row.original_amount_clp)}</td><td data-label="Abonos Facto">{reported ? clp(row.reported_paid_amount_clp) : "Sin dato Facto"}<small>Aplicado en CRM: {clp(row.paid_amount_clp)}</small></td><td data-label="Saldo operativo"><strong>{clp(balance)}</strong><small>Saldo CRM: {clp(row.balance_clp)}</small>{offsets.has(row.id) && <small>{offsets.get(row.id)}</small>}</td><td data-label="Estado y respaldo"><Status value={`${state}${reported ? " en Facto" : ""}`} tone={balance <= 0.5 ? "success" : "review"} />{reported ? <small>Actualizado {dateTime(row.reported_at)}</small> : null}{evidence ? <button className="small-command" title={`Descargar ${evidence.file_name}`} disabled={Boolean(busy)} type="button" onClick={() => void runAction(`download-${evidence.id}`, () => downloadAccountingEvidence(evidence.storage_path!, evidence.file_name), "Respaldo descargado.")}><Download size={14} /> {evidence.file_name}</button> : null}<InvoiceOffset data={data} busy={busy} runAction={runAction} purchase={row} /></td></tr>;
      })}</Table> : <Empty icon={Search} text="No hay cuentas por pagar que coincidan con los filtros." />}
    </section>
  </div>;
}

function ChecksView({ data, busy, runAction }: ActionViewProps) {
  const [params] = useSearchParams();
  const [showExcel, setShowExcel] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [query, setQuery] = useState(params.get("cheque") || "");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState(params.get("status") || "portfolio");
  const [scope, setScope] = useState("report");
  const report = data.checkPortfolio;
  const selected = scope === "report" ? reportedChecks(data) : data.checks;
  const filtered = selected.filter((row) => (!query || normalize(`${row.customer_name} ${row.bank_name} ${row.check_number} ${checkInvoiceNumbers(row)}`).includes(normalize(query))) && (!from || checkInstrumentDate(row) >= from) && (!to || checkInstrumentDate(row) <= to) && (status === "all" || row.status === status));
  const total = filtered.filter(row => row.status === "portfolio").reduce((sum, row) => sum + number(row.amount_clp), 0);
  const supplement = (row: AccountingCheck) => number((row.metadata?.verified_split as { added_amount?: number } | undefined)?.added_amount || 0);
  const additional = filtered.filter(row => row.status === "portfolio").reduce((sum, row) => sum + supplement(row), 0);
  return <div className="accounting-view-stack">
    <div className="accounting-source-actions">
      <GroupedCheckDeposit data={data} busy={busy} runAction={runAction} />
      <button className="primary-button" type="button" aria-expanded={showExcel} aria-controls="checks-excel" onClick={() => setShowExcel(!showExcel)}><Upload size={17} />{showExcel ? "Cerrar carga de cheques" : "Actualizar cheques desde Excel Facto"}</button>
    </div>
    <div id="checks-excel" hidden={!showExcel}>{showExcel ? <FactoView data={data} busy={busy} runAction={runAction} excelOnly excelProfile="facto_checks_banco_estado" /> : null}</div>
    <section className="panel">
      <div className="accounting-panel-heading">
        <div><p>Documentos por cobrar</p><h2>Cheques en cartera</h2><span>{scope === "report" && report?.verified ? `${report.fileName} · ${date(report.reportedAt || "")} · ${filtered.length} cheques` : "Registros CRM · pendientes de validar contra un informe completo"}</span></div>
        <div className="accounting-source-actions"><strong>{scope === "report" && report?.issue ? "Por revisar" : scope === "records" && report?.batchId ? "Historial sin consolidar" : clp(total)}</strong><button className="primary-button" type="button" onClick={() => setShowForm(true)}><Plus size={17} /> Registrar cheque</button></div>
      </div>
      {report?.issue ? <p role="alert" className="accounting-inline-warning">{report.issue}</p> : null}
      {scope === "report" && report?.verified && additional > 0 && <p className="accounting-table-note">Facto: {clp(total - additional)} · Otras facturas ya imputadas: {clp(additional)} · Valor físico en cartera: {clp(total)}</p>}
      <div className="accounting-filter-grid">
        <label>Origen<select value={scope} onChange={event => setScope(event.target.value)}><option value="report">Último informe confirmado Facto</option><option value="records">Todos los registros CRM</option></select></label>
        <SearchField value={query} onChange={setQuery} placeholder="Cliente, banco, cheque o factura" />
        <label>Fecha cheque desde<input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label>Fecha cheque hasta<input type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
        <label>Estado<select value={status} onChange={event => setStatus(event.target.value)}><option value="all">Todos</option><option value="portfolio">En cartera</option><option value="deposited">Depositado</option><option value="collected">Cobrado</option><option value="protested">Protestado</option><option value="voided">Anulado</option><option value="replaced">Reemplazado o vinculado</option></select></label>
      </div>
      {filtered.length ? <Table headers={["Cliente", "Banco emisor", "N.º cheque", "Factura", "Fecha cheque", "Cobro Facto", "Monto", "Estado", "Contabilidad"]}>{filtered.map(row => <tr key={row.id}>
        <td data-label="Cliente"><strong>{row.customer_name}</strong></td>
        <td data-label="Banco emisor">{row.bank_name}</td>
        <td data-label="N.º cheque">{row.check_number}</td>
        <td data-label="Factura">{checkInvoiceNumbers(row) || "Sin vincular"}</td>
        <td data-label="Fecha cheque">{date(checkInstrumentDate(row))}</td>
        <td data-label="Cobro Facto">{row.import_batch_id ? date(row.due_on) : "—"}</td>
        <td data-label="Monto">{clp(row.amount_clp)}{supplement(row) > 0 && <small>Facto {clp(number(row.amount_clp) - supplement(row))} · Adicional {clp(supplement(row))}</small>}</td>
        <td data-label="Estado"><Status value={row.status === "replaced" && row.metadata?.represented_by ? "Respaldo vinculado" : row.source_status ? `${humanize(row.status)} · Facto ${row.source_status}` : humanize(row.status)} tone={row.status === "collected" ? "success" : row.status === "protested" ? "danger" : "review"} /></td>
        <td data-label="Contabilidad"><CheckPosting check={row} data={data} busy={busy} runAction={runAction} /></td>
      </tr>)}</Table> : <Empty icon={FileCheck2} text="No hay cheques que coincidan con los filtros." />}
    </section>
    {showForm ? <CheckDialog data={data} busy={busy} close={() => setShowForm(false)} runAction={runAction} /> : null}
  </div>;
}

function CheckDialog({ data, busy, close, runAction }: ActionViewProps & { close: () => void }) {
  const [form, setForm] = useState({ receivableId: "", customerName: "", bankName: "", checkNumber: "", amountClp: "", receivedOn: today(), dueOn: "", notes: "" });
  const selectedReceivable = data.receivables.find((row) => row.id === form.receivableId);
  function selectReceivable(receivableId: string) {
    const receivable = data.receivables.find((row) => row.id === receivableId);
    setForm((current) => ({ ...current, receivableId, customerName: receivable?.customer_name || current.customerName, amountClp: receivable ? String(receivable.balance_clp) : current.amountClp }));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    await runAction("create-check", () => createAccountingCheck({
      entityId: data.entity.id,
      receivableId: form.receivableId || undefined,
      customerName: form.customerName,
      bankName: form.bankName,
      checkNumber: form.checkNumber,
      amountClp: Number(form.amountClp),
      receivedOn: form.receivedOn,
      dueOn: form.dueOn || undefined,
      notes: form.notes || undefined,
    }), "Cheque registrado en cartera; aún no se considera dinero disponible.");
    close();
  }
  return <div className="accounting-modal-backdrop"><form className="accounting-modal" onSubmit={(event) => void submit(event)}><div className="accounting-modal-heading"><div><p>Ingreso manual trazable</p><h2>Registrar cheque en cartera</h2></div><button className="icon-button" aria-label="Cerrar" type="button" onClick={close}><X /></button></div><div className="accounting-form-grid"><label className="wide">Cuenta por cobrar (opcional)<select value={form.receivableId} onChange={(event) => selectReceivable(event.target.value)}><option value="">Sin vincular por ahora</option>{data.receivables.filter((row) => row.status !== "paid").map((row) => <option key={row.id} value={row.id}>{row.customer_name} · {row.document_number} · {clp(row.balance_clp)}</option>)}</select></label><label>Cliente<input required value={form.customerName} onChange={(event) => setForm({ ...form, customerName: event.target.value })} /></label><label>Banco<input required value={form.bankName} onChange={(event) => setForm({ ...form, bankName: event.target.value })} /></label><label>N.º cheque<input required value={form.checkNumber} onChange={(event) => setForm({ ...form, checkNumber: event.target.value })} /></label><label>Monto CLP<input min="1" required type="number" value={form.amountClp} onChange={(event) => setForm({ ...form, amountClp: event.target.value })} /></label><label>Fecha recepción<input required type="date" value={form.receivedOn} onChange={(event) => setForm({ ...form, receivedOn: event.target.value })} /></label><label>Fecha vencimiento<input type="date" value={form.dueOn} onChange={(event) => setForm({ ...form, dueOn: event.target.value })} /></label><label className="wide">Observaciones<textarea rows={3} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></label></div>{selectedReceivable ? <div className="accounting-balance-check ok"><span>Documento {selectedReceivable.document_number}</span><span>Saldo {clp(selectedReceivable.balance_clp)}</span><strong>Vinculado</strong></div> : null}<div className="accounting-modal-actions"><button className="ghost-button" type="button" onClick={close}>Cancelar</button><button className="primary-button" disabled={busy === "create-check"} type="submit">{busy === "create-check" ? "Guardando…" : "Registrar en cartera"}</button></div></form></div>;
}

function PeriodsView({ data, isAdmin, busy, runAction }: ActionViewProps & { isAdmin: boolean }) {
  async function close(periodId: string) { const note = window.prompt("Observación de cierre (opcional):") || "Cierre revisado por Administración."; await runAction(`close-${periodId}`, () => closeAccountingPeriod(periodId, note), "Período cerrado. Las correcciones posteriores requieren asiento de ajuste."); }
  return <section className="panel"><div className="accounting-panel-heading"><div><p>Protección histórica</p><h2>Períodos contables</h2><span>Solo Administración puede cerrar. Finanzas puede revisar y contabilizar períodos abiertos.</span></div></div><div className="accounting-period-grid">{data.periods.map((period) => <article key={period.id}><div><strong>{periodLabel(period.starts_on)}</strong><span>{date(period.starts_on)} al {date(period.ends_on)}</span></div><Status value={period.status === "open" ? "Abierto" : period.status === "review" ? "En revisión" : "Cerrado"} tone={period.status === "closed" ? "success" : "review"} />{isAdmin && period.status !== "closed" ? <button className="small-command" disabled={Boolean(busy)} type="button" onClick={() => void close(period.id)}>{busy === `close-${period.id}` ? "Cerrando…" : "Cerrar período"}</button> : null}</article>)}</div></section>;
}

function ReportsView({ data }: { data: AccountingBootstrap }) {
  const [reportParams] = useSearchParams();
  const initialPeriod = reportPeriod(reportParams, `${new Date().getFullYear()}-01-01`, today());
  const [kind, setKind] = useState<AccountingReport["kind"]>(reportParams.get("report") === "income" ? "income" : "balance8");
  const [from, setFrom] = useState(initialPeriod.from);
  const [to, setTo] = useState(initialPeriod.to);
  const [accountId, setAccountId] = useState(data.accounts.find((row) => row.allows_posting)?.id || "");
  const [generated, setGenerated] = useState<{ key: string; report: AccountingReport; balance?: Balance } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = reportTitle(kind);
  const key = [data.entity.id, kind, from, to, kind === "ledger" ? accountId : ""].join("|");
  const current = generated?.key === key ? generated : null;
  const balance = current?.balance;

  async function generate() {
    setGenerated(null);
    setError("");
    if (!from || !to || from > to) {
      setError("Revise las fechas del período.");
      return;
    }
    setBusy(true);
    try {
      const report = await getAccountingReport({ entityId: data.entity.id, kind, from, to, accountId: kind === "ledger" ? accountId : undefined });
      if (report.kind !== kind) throw new Error("El informe recibido no corresponde a la selección.");
      // Conservar el detalle para revisión aunque la cuadratura impida exportar.
      if (kind === "balance8") setGenerated({ key, report });
      const balance = kind === "balance8" ? prepareBalance(report, data, from, to) : undefined;
      if (balance) {
        if (balance.rows.some(row => row.classification === "receivables")) {
          const control = from === today().slice(0, 4) + "-01-01" && to === today()
            ? await getReceivablesControl(data.entity.id).catch(() => null) : null;
          balance.notes.push(receivablesNote(balance, from, to, control));
        }
        try {
          const months=await readVat(data.entity.id,from,to);
          balance.tax=vatAnnex(months,from,to,data.bankTransactions);
          if (!balance.tax) balance.notes.push({title:"Sin anexo tributario",body:"No hay F29 registrados para meses completos del intervalo."});
        } catch {
          balance.notes.push({title:"Conciliación tributaria no disponible",body:"No fue posible verificar los formularios de este corte. Consultar IVA y F29 antes de interpretar el pasivo."});
        }
      }
      setGenerated({ key, report, balance });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo generar el informe.");
    } finally {
      setBusy(false);
    }
  }

  async function download(format: "pdf" | "excel") {
    if (!current) return;
    setBusy(true);
    setError("");
    try {
      const exportFile = format === "pdf" ? exportAccountingPdf : exportAccountingExcel;
      await exportFile(current.report, title, balance);
    } catch {
      setError("No se pudo descargar el archivo. Vuelva a intentarlo.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="accounting-view-stack"><section className="panel accounting-report-controls"><div className="accounting-panel-heading"><div><p>Informes derivados del libro</p><h2>Centro de informes</h2><span>Las cifras no se ingresan manualmente: se reconstruyen desde asientos contabilizados y movimientos bancarios importados.</span></div></div><div className="accounting-form-grid report"><label>Informe<select value={kind} disabled={busy} onChange={(event) => setKind(event.target.value as typeof kind)}><option value="balance8">Balance de 8 columnas</option><option value="trial">Balance de comprobación y saldos</option><option value="income">Estado de Resultados</option><option value="cashflow">Flujo de Caja bancario</option><option value="journal">Libro Diario</option><option value="ledger">Libro Mayor</option></select></label>{kind === "ledger" ? <label>Cuenta<select value={accountId} disabled={busy} onChange={(event) => setAccountId(event.target.value)}>{data.accounts.filter((row) => row.allows_posting).map((row) => <option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}</select></label> : null}<label>Desde<input type="date" required value={from} disabled={busy} onChange={(event) => setFrom(event.target.value)} /></label><label>Hasta<input type="date" required value={to} disabled={busy} onChange={(event) => setTo(event.target.value)} /></label><button className="primary-button" disabled={busy} type="button" onClick={() => void generate()}>{busy ? <LoaderCircle className="spin" size={17} /> : <Scale size={17} />} Generar</button></div>{error ? <div role="alert" className="accounting-local-error">{error}</div> : null}</section>
    {current && <section className="panel">
      <div className="accounting-panel-heading">
        <div>
          <p>{date(from)} al {date(to)}</p>
          <h2>{title}</h2>
          {balance && <p>{balance.company} · RUT {balance.rut} · CLP</p>}
          <span className="accounting-provisional-note">Informe provisorio mientras el período permanezca abierto.</span>
        </div>
        {(kind !== "balance8" || balance) && <div className="accounting-export-actions">
          <button className="ghost-button" disabled={busy} type="button" onClick={() => void download("excel")}><Download size={17} /> Excel</button>
          <button className="ghost-button" disabled={busy} type="button" onClick={() => void download("pdf")}><Download size={17} /> PDF</button>
        </div>}
      </div>
      {balance ? <BalanceReportSummary balance={balance} /> : <ReportTable report={current.report} />}
    </section>}
  </div>;
}

function BalanceReportSummary({ balance }: { balance: Balance }) {
  const { rows, footer, money, net, treasury, bankNote } = balance;
  return <div className="accounting-balance-report">
    <div className="accounting-balance-summary">
      <div className="accounting-balance-result"><span>Pérdidas del período</span><strong>{money(footer[0].values[6])}</strong></div>
      <div className="accounting-balance-result"><span>Ganancias del período</span><strong>{money(footer[0].values[7])}</strong></div>
      <div className={`accounting-balance-result principal ${net < 0 ? "negative" : ""}`}><span>{footer[1].name}</span><strong>{money(Math.abs(net))}</strong></div>
      <div className="accounting-balance-result balanced"><span>Cuadratura</span><strong>Balance cuadrado</strong></div>
      {balance.tax?.declared && <div className="accounting-balance-result" style={{gridColumn:"1 / -1"}}>
        <strong>{balance.tax.declared.label}</strong>
        <span>{balance.tax.declared.status} · Saldo tributario informativo, no se suma al balance.</span>
      </div>}
      <p style={{gridColumn:"1 / -1"}}>La cuadratura es aritmética. El IVA débito fiscal no representa por sí solo deuda exigible. <Link to="?view=vat">Revisar IVA y F29</Link></p>
      <div className="accounting-treasury-reconciliation">
        {treasury.map(([label,value],i) => <div key={label}><span>{i === 0 ? "Disponible bancario verificado" : label}</span><strong>{money(value)}</strong></div>)}
        <p><ShieldCheck size={16} /> {bankNote}</p>
      </div>
    </div>
    <Table headers={headings}>
      {[...rows, ...footer].map((row,i) => <tr className={i >= rows.length ? "accounting-report-total" : undefined} key={i}>
        <td data-label={headings[0]}>{"code" in row ? String(row.code) : ""}</td>
        <td data-label={headings[1]}>{row.name}</td>
        {row.values.map((v,j) => <td data-label={headings[j+2]} key={j}>{v ? balance.format(v) : "-"}</td>)}
      </tr>)}
    </Table>
    {balance.tax && <div>{balance.tax.notes.map(note=><p key={note.title}><strong>{note.title}.</strong> {note.body}</p>)}</div>}
    {balance.notes.length > 0 && <details>
      <summary>Partidas por revisar ({balance.notes.length})</summary>
      {balance.notes.map(note => <p key={note.title}><strong>{note.title}.</strong> {note.body}</p>)}
    </details>}
  </div>;
}

function ControlsView({ data, busy, runAction }: ActionViewProps) {
  return <section className="panel"><div className="accounting-panel-heading"><div><p>Cuadratura automática</p><h2>Centro de Control Financiero</h2><span>Las inconsistencias quedan visibles hasta resolver su causa; no se ocultan.</span></div><button className="ghost-button" disabled={Boolean(busy)} type="button" onClick={() => void runAction("controls", () => refreshAccountingControls(data.entity.id), "Controles financieros actualizados.")}><RefreshCw className={busy === "controls" ? "spin" : ""} size={17} /> Ejecutar controles</button></div>{data.controls.length ? <div className="accounting-findings-list">{data.controls.map((finding) => <article className={finding.severity} key={finding.id}><span>{finding.severity === "error" ? <AlertTriangle /> : <Search />}</span><div><strong>{finding.title}</strong><p>{finding.detail || "Requiere revisión del origen."}</p><small>{humanize(finding.entity_type || "sistema")} · {dateTime(finding.detected_at)}</small></div>{finding.amount_clp ? <b>{clp(finding.amount_clp)}</b> : null}</article>)}</div> : <Empty icon={CheckCircle2} text="No hay hallazgos abiertos en este momento." />}</section>;
}

function ReportTable({ report }: { report: AccountingReport }) { const keys = Object.keys(report.rows[0] || {}); if (!report.rows.length) return <Empty icon={FileSpreadsheet} text="El período no tiene movimientos contabilizados para este informe." />; return <Table headers={keys.map(humanize)}>{report.rows.map((row, index) => <tr className={row.code === "TOTAL" ? "accounting-report-total" : undefined} key={index}>{keys.map((key) => <td data-label={humanize(key)} key={key}>{typeof row[key] === "number" || /debit|credit|balance|assets|liabilit|loss|gain|amount|inflow|outflow|net_flow/i.test(key) ? clp(number(row[key])) : String(row[key] ?? "—")}</td>)}</tr>)}</Table>; }
function Table({ headers, children }: { headers: string[]; children: React.ReactNode }) { return <div className="accounting-table-wrap"><table className="accounting-center-table"><thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead><tbody>{children}</tbody></table></div>; }
function Status({ value, tone }: { value: string; tone: "success" | "review" | "danger" | "neutral" }) { return <span className={`accounting-status ${tone}`}>{value}</span>; }
function Empty({ icon: Icon, text, spinning = false }: { icon: typeof Landmark; text: string; spinning?: boolean }) { return <div className="accounting-empty"><Icon className={spinning ? "spin" : ""} size={26} /><span>{text}</span></div>; }
function SearchField({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) { return <label className="accounting-search"><Search size={16} /><input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} /></label>; }

type ActionRunner = (key: string, action: () => Promise<unknown>, success: string) => Promise<boolean>;
export type ActionViewProps = { data: AccountingBootstrap; busy: string; runAction: ActionRunner };
function number(value: unknown) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; }
function clp(value: unknown) { return new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 }).format(number(value)); }
function money(value: unknown) { return new Intl.NumberFormat("es-CL", { maximumFractionDigits: 2 }).format(number(value)); }
function currencyMoney(value: unknown, currency: string) { return new Intl.NumberFormat("es-CL", { style: "currency", currency: currency || "CLP", currencyDisplay: "code", maximumFractionDigits: currency === "CLP" ? 0 : 2 }).format(number(value)); }
function parseLocalizedNumber(value: string) { let text = value.trim().replace(/[^\d,.-]/g, ""); if (!text) return 0; const comma = text.lastIndexOf(","); const dot = text.lastIndexOf("."); if (comma > dot) text = text.replace(/\./g, "").replace(",", "."); else if (dot > comma) text = text.replace(/,/g, ""); else if (comma >= 0) text = text.replace(",", "."); const parsed = Number(text); return Number.isFinite(parsed) ? parsed : 0; }
function date(value: string | null | undefined) { if (!value) return "—"; const parsed = new Date(`${value.slice(0, 10)}T12:00:00`); return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString("es-CL"); }
function shortDate(value: string | null | undefined) { if (!value) return "—"; const parsed = new Date(`${value.slice(0, 10)}T12:00:00`); return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString("es-CL", { day: "2-digit", month: "short", year: "numeric" }); }
function dateTime(value: string | null) { if (!value) return "Sin fecha"; const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString("es-CL", { dateStyle: "short", timeStyle: "short" }); }
function today() { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date()); }
function normalize(value: string) { return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
function documentTypeLabel(value: string) {
  const labels: Record<string, string> = { sales_invoice: "Factura de venta", sales_exempt_invoice: "Factura de venta exenta", sales_credit_note: "Nota de crédito de venta", sales_debit_note: "Nota de débito de venta", sales_receipt: "Boleta de venta", sales_exempt_receipt: "Boleta exenta", purchase_invoice: "Factura de compra", purchase_exempt_invoice: "Factura de compra exenta", purchase_credit_note: "Nota de crédito de proveedor", purchase_debit_note: "Nota de débito de proveedor", purchase_document: "Factura extranjera", inventory_receipt: "Importación recibida", import_operation: "Operación de importación" };
  return labels[value] || humanize(value);
}
function humanize(value: string) { return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }
function accountType(value: AccountingAccount["account_type"]) { return ({ asset: "Activo", liability: "Pasivo", equity: "Patrimonio", income: "Ingreso", cost: "Costo", expense: "Gasto", result: "Resultado" } as Record<string, string>)[value] || humanize(value); }
function journalStatus(value: AccountingJournalEntry["status"]) { return ({ draft: "Borrador", suggested: "Sugerido", pending_review: "Pendiente", validated: "Validado", posted: "Contabilizado", reversed: "Reversado", voided: "Anulado" } as Record<string, string>)[value]; }
function confidence(value: AccountingReconciliationCandidate["confidence"]) { return value === "exact" ? "Coincidencia exacta" : value === "high" ? "Alta probabilidad" : "Coincidencia posible"; }
function agingBucket(due: string | null) { if (!due) return "current"; const days = Math.floor((Date.now() - new Date(`${due}T12:00:00`).getTime()) / 86400000); if (days <= 0) return "current"; if (days <= 30) return "1-30"; if (days <= 60) return "31-60"; if (days <= 90) return "61-90"; if (days <= 120) return "91-120"; return "120+"; }
function agingLabel(due: string | null) { const bucket = agingBucket(due); return bucket === "current" ? "Por vencer" : `${bucket} días`; }
function periodLabel(value: string) { return new Date(`${value}T12:00:00`).toLocaleDateString("es-CL", { month: "long", year: "numeric" }); }
function reportTitle(kind: AccountingReport["kind"]) { return ({ balance8: "Balance de 8 columnas", trial: "Balance de comprobación y saldos", income: "Estado de Resultados", cashflow: "Flujo de Caja bancario", journal: "Libro Diario", ledger: "Libro Mayor" } as Record<string, string>)[kind]; }
function factoReceivableRunStatus(value: AccountingFactoReceivablesSyncRun["status"]) { return ({ pending: "En espera", running: "Leyendo Facto", preview_ready: "Lista para revisar", applying: "Aplicando", completed: "Aplicada", partial: "Lectura parcial", failed: "Fallida", cancelled: "Cancelada" } as Record<string, string>)[value] || humanize(value); }
function factoReceivableRunTone(value: AccountingFactoReceivablesSyncRun["status"]): "success" | "review" | "danger" | "neutral" { if (["preview_ready", "completed"].includes(value)) return "success"; if (["failed", "partial", "cancelled"].includes(value)) return "danger"; return value === "pending" ? "neutral" : "review"; }
function factoReceivableRunMethod(run: AccountingFactoReceivablesSyncRun) { return run.sync_method === "api_browser" ? "API + navegación segura" : humanize(run.sync_method); }
function factoReceivableRunSummary(run: AccountingFactoReceivablesSyncRun) { const actions = run.summary.actions && typeof run.summary.actions === "object" ? run.summary.actions as Record<string, unknown> : {}; return `${number(run.read_count)} documentos · ${number(actions.create)} nuevos · ${number(actions.update)} actualizan · ${number(actions.close)} pagados · ${number(run.summary.overdue_documents)} vencidos · ${number(actions.ambiguous) + number(actions.invalid)} por revisar`; }
function factoReceivableAction(value: string) { return ({ create: "Nuevo", update: "Actualizar", close: "Marcar pagado", unchanged: "Sin cambios", ambiguous: "Coincidencia dudosa", invalid: "Datos inválidos" } as Record<string, string>)[value] || humanize(value); }
function factoReceivableActionTone(value: string): "success" | "review" | "danger" | "neutral" { if (["create", "update", "close"].includes(value)) return "success"; if (["ambiguous", "invalid"].includes(value)) return "danger"; return "neutral"; }
function factoProfileLabel(value: string) { return factoExcelProfiles.find((item) => item.id === value)?.label || humanize(value); }
function factoPreviewColumns(profile: AccountingFactoExcelProfile): { headers: string[]; values: (data: Record<string, unknown>) => React.ReactNode[] } {
  if (profile === "facto_unpaid_documents") return {
    headers: ["Destino", "Documento", "Emisión", "Contraparte", "Total", "Pagado Facto", "Impago Facto"],
    values: (data) => [data.balance_kind === "payable" ? "Por pagar" : data.balance_kind === "receivable" ? "Por cobrar" : data.balance_kind === "informational" ? "Informativo · sin deuda" : "Ajuste documental", `${data.document_type_label || "—"} · ${data.document_number || "—"}`, date(String(data.issued_on || "")), `${data.counterpart_name || "—"} ${data.counterpart_tax_id || ""}`, clp(data.total_clp), clp(data.reported_paid_clp), clp(data.reported_balance_clp)],
  };
  if (profile === "facto_checks_banco_estado") return {
    headers: ["Cliente", "Banco emisor", "N.º cheque", "Documento", "Fecha cheque", "Cobro Facto", "Monto", "Estado Facto"],
    values: (data) => [String(data.customer_name || "—"), String(data.issuer_bank || "—"), String(data.check_number || "—"), String(data.source_document_number || "—"), date(String(data.received_on || "")), date(String(data.due_on || "")), clp(data.amount_clp), String(data.source_status || "Sin informar")],
  };
  return {
    headers: ["Fecha", "Documento", "Método", "Responsable", "Monto", "Cuenta esperada"],
    values: (data) => [date(String(data.event_date || "")), `${data.document_type_label || "Documento"} ${data.document_number || ""}`, String(data.payment_method || "—"), String(data.responsible || "—"), clp(data.signed_amount_clp), String(data.expected_institution || "Por determinar")],
  };
}
