import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, FileCheck2, LoaderCircle, Plus, RefreshCw, Search, Upload, X } from "lucide-react";
import type { AccountingBootstrap } from "../../types/accounting";
import type { ManagementCostInput, ManagementCostLine, ManagementCostPreview, ManagementCostReview, ManagementCostScenario } from "../../../supabase/functions/_shared/management-cost-contract";
import { isShippingLine } from "../../../supabase/functions/_shared/management-cost-contract";
import { confirmManagementCosts, getManagementCostDraft, getManagementCostReviews, previewManagementCosts } from "../../lib/accountingApi";
import { exactDocumentLink } from "./dashboardNavigation";
import "./managementCosts.css";

const money = (n: number | null | undefined) => n == null ? "Por verificar" : n.toLocaleString("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
const kindLabel = (kind: string) => ({ estimate: "Costo estimado", price_only: "Correccion de monto", undelivered: "Unidad no entregada" }[kind] || kind);
const stateLabel = (state: string) => ({ active: "Vigente", stale: "Revisar cambios", superseded_by_cost: "Excluido: hay costo contable", pending_cost: "Costo por verificar" }[state] || state);
export function ManagementScenario({ scenario }: { scenario?: ManagementCostScenario }) {
  if (!scenario) return null;
  return <section className="accounting-management-scenario" aria-label="Escenario de gestion provisional">
    <div className="accounting-panel-heading"><div><h3>Escenario de gestion provisional</h3><span>Separado del resultado contable · CLP sin IVA</span></div><Link to="/finanzas-contabilidad?view=cost-review"><FileCheck2 size={17} /> Revisar costos</Link></div>
    {!scenario.available ? <p role="status">Estimaciones no disponibles. No se sustituyen por cero.</p> : <>
      <dl><div><dt>Costos estimados adicionales · {scenario.documents} documentos</dt><dd>{money(scenario.amountClp)}</dd></div><div><dt>Utilidad bruta con estimaciones</dt><dd>{money(scenario.grossProfitClp)}</dd></div><div><dt>Resultado operativo con estimaciones</dt><dd>{money(scenario.operatingProfitClp)}</dd></div></dl>
      <p>{scenario.remainingUnestimated} documentos sin costo ni estimacion vigente · {scenario.unresolvedNotes} notas con costo por verificar{scenario.stale ? ` · ${scenario.stale} revisiones desactualizadas` : ""}. No es utilidad final ni saldo disponible.</p>
    </>}
  </section>;
}

export function ManagementCostsView({ data, refresh }: { data: AccountingBootstrap; refresh: () => Promise<unknown> }) {
  const [records, setRecords] = useState<ManagementCostReview[]>([]);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [search, setSearch] = useState(""), [editing, setEditing] = useState(false);
  const [sourceId, setSourceId] = useState(""), [draft, setDraft] = useState<ManagementCostInput | null>(null);
  const [proposal, setProposal] = useState<ManagementCostInput[]>([]), [preview, setPreview] = useState<ManagementCostPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const submitting = useRef(false);
  const permitted = data.profile.permissions.includes("post");
  const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  async function load() {
    setLoading(true);
    try { setRecords((await getManagementCostReviews(data.entity.id)).reviews); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo leer la revision."); }
    finally { setLoading(false); }
  }
  useEffect(() => { let active = true; setLoading(true); getManagementCostReviews(data.entity.id).then(result => { if (active) setRecords(result.reviews); }).catch(e => { if (active) setError(e instanceof Error ? e.message : "No se pudo leer la revision."); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, [data.entity.id]);
  const sources = data.sources.filter(s => s.source_type === "FACTO" && s.document_type.startsWith("sales_") && normalize(`${s.folio} ${s.counterpart_name}`).includes(normalize(search)));
  async function selectSource(id: string) {
    setSourceId(id); setPreview(null); setConfirmed(false); setDraft(null); setError("");
    if (!id) return;
    setBusy(true);
    try { setDraft((await getManagementCostDraft(data.entity.id, id)).draft); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo leer el detalle original."); }
    finally { setBusy(false); }
  }
  function changeLine(index: number, update: Partial<ManagementCostLine>) {
    if (!draft) return;
    const lines = draft.lines.map((line, i) => {
      if (i !== index) return line;
      const next = { ...line, ...update };
      if (next.method === "excluded_shipping") return { ...next, costClp: 0 };
      return { ...next, costClp: Math.round(next.method === "margin" ? next.netClp * (1 - (next.marginPercent ?? 30) / 100) : next.quantity * (next.unitCostClp || 0)) };
    });
    setDraft({ ...draft, lines, amountClp: lines.reduce((sum, l) => sum + l.costClp, 0) });
  }
  function changeMethod(index: number, method: string) {
    if (method === "excluded_shipping") changeLine(index, { method, unitCostClp: null, sku: null, marginPercent: null });
    else if (method === "current_catalog") changeLine(index, { method, unitCostClp: 0, sku: "", marginPercent: null });
    else changeLine(index, { method: "margin", unitCostClp: null, sku: null, marginPercent: 30 });
  }
  async function review(rows: ManagementCostInput[]) {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(""); setNotice(""); setConfirmed(false); setPreview(null);
    try { const result = await previewManagementCosts(data.entity.id, rows); setProposal(rows); setPreview(result.preview); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo verificar la propuesta."); }
    finally { submitting.current = false; setBusy(false); }
  }
  async function fileSelected(file?: File) {
    if (!file) return;
    try {
      if (file.size > 500000) throw new Error("La propuesta supera 500 KB.");
      const value = JSON.parse(await file.text());
      if (value.format !== "climactiva_management_cost_reviews_v1" || !Array.isArray(value.rows)) throw new Error("Formato de propuesta no reconocido.");
      await review(value.rows);
    } catch (e) { setError(e instanceof Error ? e.message : "Archivo invalido."); }
  }
  async function save() {
    if (!preview || !confirmed || submitting.current) return;
    submitting.current = true; setBusy(true); setError("");
    try {
      const saved = await confirmManagementCosts(data.entity.id, proposal, preview.reviewKey);
      if (saved.saved !== proposal.length || saved.journalEntriesCreated !== 0 || saved.inventoryMovementsCreated !== 0 || saved.paymentsCreated !== 0) throw new Error("Respuesta incompleta. Actualiza las revisiones antes de repetir.");
      setNotice(`${saved.saved} revisiones guardadas. Sin asientos, movimientos de stock ni pagos.`); setPreview(null); setConfirmed(false); setDraft(null); setEditing(false);
      await load(); await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo confirmar. Consulta las revisiones antes de repetir."); }
    finally { submitting.current = false; setBusy(false); }
  }
  const shown = records.filter(r => normalize(`${r.folio} ${r.counterpart} ${kindLabel(r.kind)}`).includes(normalize(search)));
  return <section className="accounting-management-costs">
    <div className="accounting-panel-heading"><div><h2>Revision de costos de gestion</h2><span>Estimaciones y hechos confirmados · sin modificar el Libro Diario</span></div><div className="accounting-heading-actions">
      <button type="button" className="ghost-button" aria-label="Actualizar revisiones" title="Actualizar revisiones" disabled={busy || loading} onClick={() => void load()}><RefreshCw size={17} /></button>
      {permitted && <><button type="button" className="ghost-button" disabled={busy} onClick={() => { setEditing(!editing); setPreview(null); }}><Plus size={17} /> Nueva revision</button><label className="ghost-button"><Upload size={17} /> Importar propuesta<input aria-label="Importar propuesta de costos" type="file" accept=".json,application/json" disabled={busy} onChange={e => { void fileSelected(e.target.files?.[0]); e.target.value = ""; }} /></label></>}
    </div></div>
    <ManagementScenario scenario={data.dashboard.current.managementScenario} />
    {error && <p role="alert" className="accounting-local-error">{error}</p>}{notice && <p role="status" className="notice-banner success"><Check size={17} />{notice}</p>}
    <label className="accounting-management-search"><Search size={17} />Documento o cliente<input aria-label="Buscar revision" value={search} onChange={e => setSearch(e.target.value)} /></label>
    {editing && permitted && !preview && <form onSubmit={e => { e.preventDefault(); if (draft) void review([draft]); }}>
      <fieldset disabled={busy}><div className="accounting-form-grid"><label className="wide">Documento<select aria-label="Documento" value={sourceId} onChange={e => void selectSource(e.target.value)} required><option value="">Seleccionar documento</option>{sources.map(s => <option key={s.id} value={s.id}>{s.document_type === "sales_credit_note" ? "NC" : "Venta"} {s.folio} · {s.issued_on} · {s.counterpart_name}</option>)}</select></label>
      {draft && <><label>Tratamiento<select value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value as ManagementCostInput["kind"] })}>{draft.kind === "estimate" ? <option value="estimate">Estimacion, no costo historico</option> : <><option value="price_only">Solo correccion de monto</option><option value="undelivered">Unidad nunca entregada</option></>}</select></label>
        {draft.kind === "estimate" && <label>Naturaleza<select disabled={draft.lines.some(line => line.method === "excluded_shipping")} value={draft.scope} onChange={e => setDraft({ ...draft, scope: e.target.value as ManagementCostInput["scope"] })}><option value="goods">Mercaderia</option><option value="mixed">Mercaderia y servicios</option><option value="advance">Anticipo por revisar</option><option value="service">Servicio</option><option value="difference">Diferencia documental</option></select></label>}
        <label className="wide">Evidencia<textarea required minLength={30} maxLength={2000} rows={3} value={draft.evidence} onChange={e => setDraft({ ...draft, evidence: e.target.value })} /></label></>}
      </div>
      {draft?.lines.map((line, i) => <div className="accounting-management-line" key={line.line}><strong>{line.line}. {line.description}</strong><span>{line.quantity} unidades · neto {money(line.netClp)}</span>
        <label>Base<select value={line.method} onChange={e => changeMethod(i, e.target.value)}>
          <option value="margin">Margen estimado</option>
          {!isShippingLine(line.description) && <option value="current_catalog">Costo actual verificado</option>}
          {draft.scope === "mixed" && draft.lines.length > 1 && isShippingLine(line.description)
            && <option value="excluded_shipping">Excluir despacho</option>}
        </select></label>
        {line.method === "excluded_shipping" ? <span>Despacho fuera de la estimación</span> : line.method === "margin" ? <label>Margen %<input type="number" min="0" max="99.99" step=".01" required value={line.marginPercent ?? ""} onChange={e => changeLine(i, { marginPercent: Number(e.target.value) })} /></label> : <><label>SKU<input required value={line.sku || ""} onChange={e => changeLine(i, { sku: e.target.value })} /></label><label>Costo unitario CLP<input type="number" min=".01" step=".01" required value={line.unitCostClp ?? ""} onChange={e => changeLine(i, { unitCostClp: Number(e.target.value) })} /></label></>}{line.method !== "excluded_shipping" && <span>Costo estimado {money(line.costClp)}</span>}</div>)}
      <button type="submit" className="primary-button" disabled={!draft || busy}><FileCheck2 size={17} /> Revisar propuesta</button></fieldset>
    </form>}
    {preview && <section aria-label="Propuesta de costos revisada"><div className="accounting-panel-heading"><h3>{preview.rows.length} revisiones · {money(preview.totalEstimatedClp)} estimados</h3><button className="ghost-button" title="Cerrar propuesta" aria-label="Cerrar propuesta" disabled={busy} onClick={() => setPreview(null)}><X size={17} /></button></div>
      <ReviewTable rows={preview.rows} />
      <label className="accounting-report-confirmation"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} /><span>Confirme identidades, cantidades, moneda CLP y evidencia. Las estimaciones no son costos historicos. Esta revision no crea asientos, stock ni reembolsos.</span></label>
      <button className="primary-button" type="button" disabled={busy || !confirmed} onClick={() => void save()}>{busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />} Guardar revisiones</button>
    </section>}
    <h3>Revisiones guardadas · {records.length}</h3>
    {loading ? <p role="status">Cargando revisiones...</p> : <ReviewTable rows={shown} />}
  </section>;
}
function ReviewTable({ rows }: { rows: ManagementCostReview[] }) {
  return <div className="table-scroll"><table><thead><tr><th>Documento</th><th>Tratamiento</th><th>Costo de gestion</th><th>Estado y evidencia</th></tr></thead><tbody>{rows.map(row => <tr key={row.sourceDocumentId}>
    <td data-label="Documento"><Link to={exactDocumentLink(row.sourceDocumentId, row.date)}>{row.kind === "estimate" ? "Venta" : "NC"} {row.folio}</Link><div>{row.date}</div><small>{row.counterpart}</small></td>
    <td data-label="Tratamiento">{kindLabel(row.kind)}<div>{({ advance: "Anticipo por revisar", difference: "Diferencia documental", service: "Servicio", goods: "Mercaderia", mixed: "Base mixta", note: "Hecho confirmado" })[row.scope]}</div></td>
    <td data-label="Costo de gestion">{row.kind === "estimate" ? money(row.amountClp) : "Sin ajuste contable"}</td>
    <td data-label="Estado y evidencia"><strong>{stateLabel(row.state)}</strong><p>{row.detail}</p>{row.lines.some(l => l.method === "excluded_shipping") && <p>Despacho fuera de la estimación.</p>}<details><summary>Evidencia · revision {row.revision}</summary><p>{row.evidence}</p>{row.lines.map(l => <p key={l.line}>{l.description} · {l.quantity} · {l.method === "excluded_shipping" ? "Despacho excluido" : l.method === "current_catalog" ? `${l.sku} · costo actual ${money(l.unitCostClp)}` : `margen ${l.marginPercent}%`}{l.method !== "excluded_shipping" && <> · costo estimado {money(l.costClp)}</>}</p>)}{row.reviewedAt && <small>{new Date(row.reviewedAt).toLocaleString("es-CL")}</small>}</details></td>
  </tr>)}</tbody></table>{!rows.length && <p>Sin revisiones para esta seleccion.</p>}</div>;
}
