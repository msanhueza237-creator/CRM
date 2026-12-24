import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { getStoreSalesReview } from "../../lib/accountingApi";
import type { StoreSale, StoreSalesReview } from "../../../supabase/functions/_shared/store-sales-review";

const reasons: Record<StoreSale["reason"], string> = {
  missing: "Sin folio coincidente",
  identity: "Revisar RUT",
  ambiguous: "Coincidencia no concluyente",
  cancelled: "Cancelado con pago",
  invalid: "Datos incompletos",
  candidate: "Posible coincidencia",
  journal: "Referencia contable",
  credit: "Revisar nota de crédito",
};
const stamp = (iso: string) => new Date(iso).toLocaleString("es-CL", {
  timeZone: "America/Santiago", dateStyle: "short", timeStyle: "short",
});

export function StoreSalesReviewPanel({ entityId }: { entityId: string }) {
  const [report, setReport] = useState<StoreSalesReview | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [year, setYear] = useState("");
  const [includeCandidates, setIncludeCandidates] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getStoreSalesReview(entityId, controller.signal).then(data => {
      if (!controller.signal.aborted) setReport(data);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [entityId, revision]);

  const current = report?.today.slice(0, 4) ?? "";
  const selected = year || current;
  const rows = report?.rows.filter(r => selected === "all" || !r.paidOn || r.paidOn.startsWith(selected)) ?? [];
  const pending = rows.filter(r => !["candidate", "journal"].includes(r.reason));
  const years = Array.from(new Set([current, ...report?.rows.map(r => r.paidOn?.slice(0, 4) || current) ?? []])).sort().reverse();
  const busy = !report && !failed;
  return <div className="accounting-mp-reports">
    <div className="accounting-panel-heading">
      <div><p>Tiendanube · Facto</p><h3>Pedidos pagados y documentos de venta</h3></div>
      <button type="button" className="ghost-button" disabled={busy} onClick={() => {
        setFailed(false); setReport(null); setRevision(v => v + 1);
      }}><RefreshCw size={16} /> Actualizar cruce</button>
    </div>
    {busy && <p role="status">Consultando pedidos y folios…</p>}
    {failed && <p role="alert" className="accounting-local-error">Cruce no disponible. Revisa la conexión de Tiendanube y Facto.</p>}
    {report && <>
      <small>Última sincronización: Tiendanube {stamp(report.ordersAt)} · Facto {stamp(report.factoAt)}</small>
      <div className="accounting-mp-report-controls">
        <label>Año del pago<select value={selected} onChange={e => setYear(e.target.value)}>
          {years.map(y => <option key={y}>{y}</option>)}<option value="all">Todos</option>
        </select></label>
        <label><span><input type="checkbox" checked={includeCandidates} onChange={e => setIncludeCandidates(e.target.checked)} /> Mostrar posibles coincidencias</span></label>
      </div>
      <p role="status" className={pending.length ? "accounting-review-note" : "accounting-table-note"}>
        {pending.length} de {rows.length} pedidos por revisar · {rows.length - pending.length} con posible folio o referencia contable.
      </p>
      {(includeCandidates ? rows : pending).length > 0 && <details>
        <summary>Ver detalle por pedido</summary>
        <div className="accounting-table-wrapper"><table aria-label="Cruce de pedidos pagados y folios Facto">
          <thead><tr><th>Pedido</th><th>Pago</th><th>Bruto CLP</th><th>Envío en tienda</th><th>Revisión</th><th>Folio posible</th></tr></thead>
          <tbody>{(includeCandidates ? rows : pending).map(r => <tr key={r.order}>
            <td>#{r.order}</td><td>{r.paidOn?.split("-").reverse().join("-") ?? "Sin fecha"}</td>
            <td>{r.amount === null ? "Sin verificar" : "$" + r.amount.toLocaleString("es-CL")}</td>
            <td>{r.delivery}</td><td>{reasons[r.reason]}</td><td>{r.references.join(", ") || "Sin identificar"}</td>
          </tr>)}</tbody>
        </table></div>
      </details>}
    </>}
  </div>;
}
