import { useEffect, useRef, useState } from "react";
import { CheckCheck, Search } from "lucide-react";
import { confirmForeignDocumentaryReview, getForeignReviewOperations, previewForeignDocumentaryReview,
  type ForeignDocumentaryReviewPreview } from "../../lib/accountingApi";
import type { AccountingSourceDocument } from "../../types/accounting";

export function ForeignDocumentaryReview({ entityId, sources, onReviewed }: {
  entityId: string; sources: AccountingSourceDocument[]; onReviewed: () => Promise<unknown>;
}) {
  const candidates = sources.filter(row => row.source_type === "FACTO" && row.document_type === "purchase_document" && row.status === "pending" && row.data_quality === "pending");
  const [operations, setOperations] = useState<Array<{ id: string; reference: string; title: string }>>([]);
  const [operationId, setOperationId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<ForeignDocumentaryReviewPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const running = useRef(false);
  const available = candidates.length > 0;
  const clp = (value: number) => new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" }).format(value);
  useEffect(() => {
    if (!available) return;
    let active = true;
    void getForeignReviewOperations().then(result => { if (active) setOperations(result.operations); })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : "No se pudieron consultar las importaciones."); });
    return () => { active = false; };
  }, [available]);
  function invalidate() { setPreview(null); setConfirmed(false); setError(""); }
  async function review() {
    if (running.current || uncertain) return;
    running.current = true; setBusy(true); invalidate();
    try {
      const result = await previewForeignDocumentaryReview({ entityId, operationId, documentIds: selected, reason });
      if (!result.preview?.reviewKey || result.preview.operation.id !== operationId
        || result.preview.documents.length !== selected.length || result.preview.documents.some(row => !selected.includes(row.id)))
        throw new Error("Previsualizacion incompleta. No se puede confirmar.");
      setPreview(result.preview);
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo previsualizar."); }
    finally { running.current = false; setBusy(false); }
  }
  async function confirm() {
    if (!preview || !confirmed || running.current || uncertain || saved) return;
    running.current = true; setBusy(true); setError("");
    try {
      const result = await confirmForeignDocumentaryReview({ entityId, operationId, documentIds: selected, reason }, preview.reviewKey);
      if (result.reviewed !== selected.length || result.operationId !== operationId || Math.abs(result.netClp-preview.netClp) > 0.01
        || result.journalEntriesCreated !== 0 || result.payablesCreated !== 0 || result.inventoryMovementsCreated !== 0)
        throw new Error("Resultado incompleto; verifica los documentos antes de repetir.");
      setSaved(`${result.reviewed} facturas validadas y vinculadas a ${preview.operation.reference}.`);
      try { await onReviewed(); } catch { setError("Confirmacion guardada. Actualiza la pantalla sin repetirla."); }
    } catch (e) { setUncertain(true); setError(`${e instanceof Error ? e.message : "No se pudo verificar el resultado."} Actualiza y verifica antes de repetir.`); }
    finally { running.current = false; setBusy(false); }
  }
  if (!available && !saved) return null;
  return <section className="panel foreign-documentary-review">
    <div className="accounting-panel-heading"><div><p>Facturas internacionales</p><h2>Confirmacion documental</h2></div><CheckCheck size={24} /></div>
    {saved ? <p role="status">{saved}</p> : <>
      <fieldset disabled={busy || uncertain}>
        <legend>Facturas de la importacion</legend>
        {candidates.map(row => <label className="accounting-report-confirmation" key={row.id}>
          <input type="checkbox" checked={selected.includes(row.id)} onChange={e => { invalidate(); setSelected(e.target.checked ? [...selected,row.id] : selected.filter(id => id !== row.id)); }} />
          <span>Factura {row.folio} · {row.issued_on} · {row.counterpart_name}</span>
        </label>)}
        <div className="accounting-filter-grid"><label>Importacion<select aria-label="Importacion" value={operationId} onChange={e => { invalidate(); setOperationId(e.target.value); }}>
          <option value="">Seleccionar importacion</option>{operations.map(row => <option key={row.id} value={row.id}>{row.reference} · {row.title}</option>)}
        </select></label></div>
        <label className="foreign-review-reason">Respaldo de la confirmacion<textarea value={reason} maxLength={1200} rows={3}
          onChange={e => { invalidate(); setReason(e.target.value); }} /></label>
      </fieldset>
      {!preview ? <button className="ghost-button" type="button" disabled={busy || uncertain || !operationId || !selected.length || selected.length > 20 || reason.trim().length < 20} onClick={() => void review()}><Search size={17} /> Previsualizar vinculacion</button> : <>
        <p>{preview.operation.title}</p>
        <ul>{preview.documents.map(row => <li key={row.id}>Factura {row.folio}: {clp(row.netClp)} netos</li>)}</ul>
        <p><strong>Total neto: {clp(preview.netClp)}</strong></p>
        <label className="accounting-report-confirmation"><input type="checkbox" checked={confirmed} disabled={busy || uncertain} onChange={e => setConfirmed(e.target.checked)} />
          <span>Confirmo que estas facturas pertenecen a la importacion seleccionada y ya estan revisadas y contabilizadas en Facto. No se crearan asientos, deudas, pagos ni movimientos de inventario en el CRM.</span></label>
        <button className="primary-button" type="button" disabled={busy || uncertain || !confirmed} onClick={() => void confirm()}><CheckCheck size={17} /> Confirmar revision y vinculo</button>
      </>}
    </>}
    {error ? <p role="alert" className="accounting-local-error">{error}</p> : null}
  </section>;
}
