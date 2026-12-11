import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FileSearch, RefreshCw, ListPlus } from "lucide-react";
import { applyMercadoPagoReport, downloadAccountingEvidence, getMercadoPagoReports, reviewMercadoPagoReport } from "../../lib/accountingApi";
import type { MercadoPagoReleaseReport, MercadoPagoReleaseReview, MercadoPagoImportResult, MercadoPagoImportDecision } from "../../../supabase/functions/_shared/mercado-pago-contract";

const money = (amount: number) => new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 2 }).format(amount);
const date = (value: string) => new Date(value).toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "short", timeStyle: "short" });
const day = (value: string) => new Date(value).toLocaleDateString("es-CL", { timeZone: "America/Santiago" });
const labels: Record<string, string> = { payment: "Pagos y abonos", payout: "Retiros", withdrawal: "Transferencias", reserve_for_payment: "Retenciones por consumos", reserve_for_payout: "Retenciones por retiros", reserve_for_dispute: "Retenciones por reclamos", refund: "Devoluciones" };

const decisions: Record<MercadoPagoImportDecision, string> = { new: "Nuevo verificable", registered: "Registrado", reserve: "Reserva excluida", historical: "Historico protegido", review: "Coincidencia por revisar", period: "Periodo no abierto", unsupported: "Concepto por revisar" };
export function MercadoPagoReportsPanel({ entityId, onImported }: { entityId: string; onImported?: () => void }) {
  const [reports, setReports] = useState<MercadoPagoReleaseReport[] | null>(null);
  const [selected, setSelected] = useState("");
  const [review, setReview] = useState<MercadoPagoReleaseReview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [applied, setApplied] = useState<MercadoPagoImportResult | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setReports(null); setSelected(""); setReview(null); setError(""); setBusy(false); setPage(0); setConfirmed(false); setApplied(null);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [entityId]);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setError("");
    try { await action(controller.signal); }
    catch (caught) { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "No se pudo consultar el reporte."); }
    finally { if (pending.current === controller) { pending.current = null; setBusy(false); } }
  }
  async function refresh(signal: AbortSignal) {
    setReview(null); setConfirmed(false); setApplied(null);
    const result = await getMercadoPagoReports(entityId, signal);
    if (!signal.aborted) { setReports(result.reports); setSelected(result.reports[0]?.id || ""); }
  }
  async function inspect(signal: AbortSignal) {
    setReview(null); setPage(0); setFilter("all"); setConfirmed(false); setApplied(null);
    const result = await reviewMercadoPagoReport(entityId, selected, signal);
    if (!signal.aborted) setReview(result);
  }
  async function apply(signal: AbortSignal) {
    if (!confirmed || !review?.importPlan || review.importPlan.errors.length || !review.importPlan.counts.new) return;
    const current = review;
    setConfirmed(false);
    try {
      const result = await applyMercadoPagoReport(entityId, current.report.id, current.importPlan!.key, signal);
      if (!signal.aborted) { setApplied(result); setReview(null); onImported?.(); }
    } catch (caught) {
      // An interrupted response is not evidence that nothing was written. Require a new review.
      if (!signal.aborted) setReview(null);
      throw caught;
    }
  }
  const rows = review?.rows.filter(row => filter === "all" || row.kind === filter || row.comparison === filter) || [];
  return <section className="accounting-mp-reports" aria-label="Reportes Mercado Pago">
    <div className="accounting-panel-heading"><div><h3>Liberaciones y retiros</h3><p>Cuenta Mercado Pago · CLP · Revisión contable</p></div>
      <button className="ghost-button" disabled={busy} onClick={() => void run(refresh)}><RefreshCw size={17} /> Consultar reportes</button></div>
    {error ? <p role="alert" className="accounting-local-error"><AlertTriangle size={16} />{error}</p> : null}
    {busy ? <p role="status">Verificando reporte completo…</p> : null}
    {reports?.length === 0 ? <p>No hay reportes terminados disponibles.</p> : null}
    {reports && reports.length > 0 ? <div className="accounting-mp-report-controls">
      <label>Periodo informado por Mercado Pago<select value={selected} disabled={busy} onChange={event => { setSelected(event.target.value); setReview(null); setConfirmed(false); setApplied(null); }}>
        {reports.map(report => <option key={report.id} value={report.id}>{day(report.beginDate)} a {day(report.endDate)}{report.status === "enabled" ? "" : ` · ${report.status}`}</option>)}
      </select></label>
      <button className="primary-button" disabled={busy || !selected || reports.find(report => report.id === selected)?.status !== "enabled"} onClick={() => void run(inspect)}><FileSearch size={17} /> Revisar reporte</button>
    </div> : null}
    {reports?.find(report => report.id === selected) ? <p className="accounting-table-note">{date(reports.find(report => report.id === selected)!.beginDate)} a {date(reports.find(report => report.id === selected)!.endDate)} · Hora de Chile</p> : null}
    {applied ? <div role="status" className="accounting-review-note accounting-mp-verified"><CheckCircle2 size={17} /><div><strong>{applied.imported} movimientos registrados</strong><p>{money(applied.credits)} abonos · {money(applied.debits)} cargos · {applied.excluded} eventos excluidos</p><p>Sin conciliar · Sin nuevos asientos · Saldos de control sin modificar</p></div></div> : null}
    {review ? <>
      <div className={review.balanced ? "accounting-review-note accounting-mp-verified" : "accounting-local-error"} role="status">
        {review.balanced ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}<strong>{review.balanced ? "Saldos cuadrados" : "Diferencias por revisar"}</strong>
        <span>Solo revisión · No aplicado a la contabilidad</span>
      </div>
      <dl className="accounting-mp-totals">{[["Saldo inicial", review.opening], ["Créditos", review.credits], ["Débitos", review.debits], ["Saldo final", review.closing], ["Diferencia", review.difference]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{money(Number(value))}</dd></div>)}</dl>
      <p>{review.rows.length} eventos · {review.comparison.new} sin coincidencia · {review.comparison.duplicate} duplicados exactos · {review.comparison.review} posibles coincidencias por revisar</p>
      {review.errors.map((message, i) => <p key={i} className="accounting-local-error">{message}</p>)}
      {review.importPlan ? <div className="accounting-mp-import">
        <h4>Registro de movimientos verificables</h4>
        <p>{Object.entries(review.importPlan.counts).map(([key, count]) => `${decisions[key as MercadoPagoImportDecision]}: ${count}`).join(" · ")}</p>
        <p>Abonos por registrar: {money(review.importPlan.credits)} · Cargos por registrar: {money(review.importPlan.debits)}</p>
        {review.importPlan.legacyThrough ? <p className="accounting-table-note">Historico protegido hasta {review.importPlan.legacyThrough}. Comisiones, diferencias y reservas permanecen separadas.</p> : null}
        {review.importPlan.errors.map((message, i) => <p role="alert" key={i} className="accounting-local-error">{message}</p>)}
        {review.balanced && !review.importPlan.errors.length && review.importPlan.counts.new > 0 ? <>
          <label className="accounting-mp-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} /><span>Confirmo registrar estos {review.importPlan.counts.new} movimientos sin conciliar, sin crear asientos y sin modificar saldos ni registros historicos.</span></label>
          <button className="primary-button" disabled={busy || !confirmed} onClick={() => void run(apply)}><ListPlus size={17} /> Registrar movimientos</button>
        </> : <p>No hay movimientos nuevos habilitados para registrar.</p>}
      </div> : null}
      <div className="accounting-table-wrapper"><table><thead><tr><th>Concepto del proveedor</th><th>Eventos</th><th>Créditos</th><th>Débitos</th></tr></thead><tbody>{review.groups.map(group => <tr key={group.description}><td>{labels[group.description] || group.description}</td><td>{group.count}</td><td>{money(group.credits)}</td><td>{money(group.debits)}</td></tr>)}</tbody></table></div>
      <div className="accounting-mp-report-controls"><label>Eventos<select aria-label="Filtrar eventos" value={filter} onChange={event => { setFilter(event.target.value); setPage(0); }}>
        <option value="all">Todos</option><option value="withdrawal">Retiros y transferencias</option><option value="reserve">Retenciones y liberaciones</option><option value="movement">Otros movimientos</option><option value="review">Posibles duplicados</option>
      </select></label><button className="ghost-button" disabled={busy} onClick={() => void run(() => downloadAccountingEvidence(review.evidencePath, review.report.fileName))}><Download size={17} /> Original CSV</button></div>
      <div className="accounting-table-wrapper"><table><thead><tr><th>Fecha Chile / ID</th><th>Concepto</th><th>Importe CLP</th><th>Revisión</th></tr></thead><tbody>{rows.slice(page * 30, (page + 1) * 30).map(row => <tr key={row.rowNumber}><td>{date(row.instant)}<br /><small>{row.sourceId}</small></td><td>{labels[row.description] || row.description}</td><td>{money(row.amount)}</td><td>{review.importPlan ? decisions[review.importPlan.items.find(item => item.eventKey === row.eventKey)?.decision || "review"] : row.comparison === "review" ? "Posible duplicado" : row.comparison === "duplicate" ? "Ya registrado" : "Sin coincidencia"}</td></tr>)}</tbody></table></div>
      <div className="accounting-mp-report-controls"><button className="ghost-button" disabled={page === 0} onClick={() => setPage(value => value - 1)}>Anterior</button><span>{rows.length ? page * 30 + 1 : 0}–{Math.min((page + 1) * 30, rows.length)} de {rows.length}</span><button className="ghost-button" disabled={(page + 1) * 30 >= rows.length} onClick={() => setPage(value => value + 1)}>Siguiente</button></div>
      {review.warnings.map(message => <p key={message} className="accounting-table-note">{message}</p>)}
      <p className="accounting-table-note">{review.controlRows} filas de control excluidas de movimientos · Horas de Chile · Reporte {review.report.id}</p>
    </> : null}
  </section>;
}
