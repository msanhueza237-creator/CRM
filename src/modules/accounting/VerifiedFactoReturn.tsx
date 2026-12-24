import { useRef, useState } from "react";
import { Check, FileCheck2, LoaderCircle } from "lucide-react";
import { confirmFactoCostReturn, reviewFactoCostReturn } from "../../lib/accountingApi";
import type { AccountingPeriod, AccountingSourceDocument } from "../../types/accounting";
import type { FactoCostReturnPreview } from "../../../supabase/functions/_shared/facto-cost-return-contract";
import { validVerifiedCostInput } from "./verifiedFactoCostPolicy";

type Props = { entityId: string; source: AccountingSourceDocument; periods: AccountingPeriod[]; onImported: () => Promise<unknown> };
const clp = (n: number) => new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" }).format(n);

export function VerifiedFactoReturn({ entityId, source, periods, onImported }: Props) {
  const [amount, setAmount] = useState("");
  const [evidence, setEvidence] = useState("");
  const [returned, setReturned] = useState(false);
  const [kind, setKind] = useState<FactoCostReturnPreview["kind"]>("saleable_return");
  const [replacementFolio, setReplacementFolio] = useState("");
  const [unitCost, setUnitCost] = useState("");
  const [allocationConfirmed, setAllocationConfirmed] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [preview, setPreview] = useState<FactoCostReturnPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<{ entryId: string; amountClp: number } | null>(null);
  const running = useRef(false);
  const eligible = source.source_type === "FACTO" && source.document_type === "sales_credit_note" && source.currency === "CLP"
    && ["validated", "posted"].includes(source.status) && source.data_quality === "validated"
    && periods.some(p => p.status === "open" && source.issued_on && source.issued_on >= p.starts_on && source.issued_on <= p.ends_on);
  const undelivered = kind === "undelivered";
  const reinvoiced = kind === "reinvoiced";
  const valid = eligible && validVerifiedCostInput(amount, evidence, returned)
    && (!reinvoiced || allocationConfirmed && /^\d+$/.test(replacementFolio))
    && (!undelivered || allocationConfirmed && Number.isSafeInteger(Number(unitCost)) && Number(unitCost) > 0);
  function invalidate() { setPreview(null); setConfirmed(false); setError(""); }
  async function submit(apply: boolean) {
    if (!valid || running.current || saved || (apply && (!preview || !confirmed))) return;
    running.current = true; setBusy(true); setError("");
    const input = { entityId, sourceDocumentId: source.id, amountClp: Number(amount), evidence: evidence.trim(), kind,
      saleableReturnConfirmed: kind === "saleable_return" && returned, notDeliveredConfirmed: undelivered && returned,
      ...(reinvoiced ? { replacementFolio, singleDeliveryConfirmed: returned } : {}),
      historicalAllocationConfirmed: allocationConfirmed, historicalUnitCostClp: undelivered ? Number(unitCost) : undefined };
    try {
      if (!apply) {
        const result = await reviewFactoCostReturn(input);
        if (!result.preview?.reviewKey || result.preview.id !== source.id || result.preview.amountClp !== Number(amount)
          || reinvoiced && (result.preview.kind !== "reinvoiced" || result.preview.replacement?.folio !== replacementFolio)
          || undelivered && (result.preview.kind !== "undelivered" || !result.preview.unitEvidence)) throw new Error("Revision incompleta. No se registro el ajuste.");
        setPreview(result.preview); setConfirmed(false);
      } else {
        const result = await confirmFactoCostReturn(input, preview!.reviewKey);
        if (result.status !== "posted" || result.amountClp !== Number(amount) || !result.entryId) throw new Error("Respuesta incompleta. Revisar el libro antes de repetir.");
        setSaved(result);
        try { await onImported(); } catch { setError("Ajuste registrado. No se pudo refrescar la vista; recarga sin repetir el registro."); }
      }
    } catch (caught) { setPreview(null); setConfirmed(false); setError(caught instanceof Error ? caught.message : "No se pudo verificar. Revisar el libro antes de repetir."); }
    finally { running.current = false; setBusy(false); }
  }
  return <section className="panel facto-cost-return">
    <div className="accounting-panel-heading"><div><p>Nota de credito</p><h2>{undelivered ? "Correccion por no entrega" : "Reversa de costo verificada"}</h2><span>Nota {source.folio} · {source.counterpart_name} · {source.issued_on}</span></div><FileCheck2 size={24} /></div>
    {saved ? <div role="status" className="accounting-balance-check ok"><Check size={18} /><strong>{undelivered ? "Ajuste incorporado" : "Reversa incorporada"}: {clp(saved.amountClp)}</strong><span>Asiento {saved.entryId}</span></div> : <>
      <fieldset disabled={busy || !eligible} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="accounting-form-grid">
          <label>Motivo del ajuste<select value={kind} onChange={e => { setKind(e.target.value as typeof kind); setReturned(false); setAllocationConfirmed(false); setEvidence(""); setAmount(""); setReplacementFolio(""); invalidate(); }}><option value="saleable_return">Devolucion fisica vendible</option><option value="undelivered">Mercaderia no entregada</option><option value="reinvoiced">Anulación por refacturación</option></select></label>
          <label>{reinvoiced ? "Costo de la factura anulada CLP" : undelivered ? "Costo total no entregado CLP" : "Costo devuelto CLP"}<input type="number" min="1" step="1" value={amount} onChange={e => { setAmount(e.target.value); setAllocationConfirmed(false); invalidate(); }} /></label>
          {reinvoiced && <label>Folio de reemplazo<input inputMode="numeric" value={replacementFolio} onChange={e => { setReplacementFolio(e.target.value); setReturned(false); setAllocationConfirmed(false); invalidate(); }} /></label>}
          {undelivered ? <label>Costo historico unitario CLP<input type="number" min="1" step="1" value={unitCost} onChange={e => { setUnitCost(e.target.value); setAllocationConfirmed(false); invalidate(); }} /></label> : null}
          <label className="wide">{reinvoiced ? "Respaldo de la refacturación y de la entrega" : undelivered ? "Evidencia del costo historico y no entrega" : "Evidencia de costo y reversa en Facto"}<textarea rows={4} minLength={20} maxLength={500} value={evidence} onChange={e => { setEvidence(e.target.value); setAllocationConfirmed(false); invalidate(); }} /></label>
        </div>
        {reinvoiced ? <>
          <label className="accounting-report-confirmation"><input type="checkbox" checked={returned} onChange={e => { setReturned(e.target.checked); invalidate(); }} />Hubo una única entrega, la de la factura de reemplazo. Las unidades no entregadas permanecieron en bodega.</label>
          <label className="accounting-report-confirmation"><input type="checkbox" checked={allocationConfirmed} onChange={e => { setAllocationConfirmed(e.target.checked); invalidate(); }} />Verifiqué ambos costos históricos. Solo se revierte el costo de la factura anulada, sin devolución física.</label>
        </> : <label className="accounting-report-confirmation"><input type="checkbox" checked={returned} onChange={e => { setReturned(e.target.checked); invalidate(); }} /><span>{undelivered ? "La mercaderia nunca se entrego y consta una confirmacion vigente en Costos de gestion. No hubo retorno fisico; este ajuste no registra stock ni reembolso." : "Mercaderia devuelta fisicamente y disponible para vender; costo historico y reversa comprobados en Facto. No incluye equipos en revision, estimaciones ni movimientos de stock nuevos."}</span></label>}
        {undelivered ? <label className="accounting-report-confirmation"><input type="checkbox" checked={allocationConfirmed} onChange={e => { setAllocationConfirmed(e.target.checked); invalidate(); }} /><span>Concilie todas las lineas de la factura con su costo historico contabilizado y verifique el costo unitario de esta nota. No estoy usando un porcentaje ni un costo actual sin respaldo historico.</span></label> : null}
        {!preview ? <button className="primary-button" type="button" disabled={!valid || busy} onClick={() => void submit(false)}>{busy ? <LoaderCircle className="spin" size={17} /> : <FileCheck2 size={17} />} {undelivered ? "Revisar ajuste" : "Revisar reversa"}</button> : <>
          <div className="accounting-balance-check"><span>Factura {preview.invoiceFolio} · Costo original {clp(preview.originalCost)}</span><span>Reversas previas {clp(preview.otherReversals)}</span><span>Fecha {preview.date}</span></div>
          <div className="accounting-balance-check"><span>Debe inventario {clp(preview.amountClp)}</span><span>Haber costo de ventas {clp(preview.amountClp)}</span><strong>Costo restante {clp(preview.remainingCost)}</strong></div>
          {preview.unitEvidence ? <p>{preview.unitEvidence.description} · {preview.unitEvidence.quantity} unidad(es) · {clp(preview.unitEvidence.unitCostClp)} de costo unitario · Ajuste propio del CRM, no una reversa importada de Facto.</p> : null}
          {preview.replacement && <p>Factura vigente {preview.replacement.folio}: se conserva un costo de {clp(preview.replacement.costClp)}. Entregadas: {preview.replacement.delivered}. Permanecieron en bodega: {preview.replacement.retained}.</p>}
          <label className="accounting-report-confirmation"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /><span>Confirmo este ajuste contable sin modificar ventas, IVA, bancos, pagos ni cantidades de stock.</span></label>
          <button className="primary-button" type="button" disabled={!confirmed || busy} onClick={() => void submit(true)}>{busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />} {reinvoiced ? "Registrar ajuste por refacturación" : undelivered ? "Registrar ajuste por no entrega" : "Importar reversa verificada"}</button>
        </>}
      </fieldset>
      {!eligible ? <p className="accounting-local-error">Solo notas de credito Facto validadas en CLP y periodo abierto.</p> : null}
    </>}
    {error ? <p role="alert" className="accounting-local-error">{error}</p> : null}
  </section>;
}
