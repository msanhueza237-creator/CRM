import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { verifyMercadoPagoConnection } from "../../lib/accountingApi";
import type { MercadoPagoConnection } from "../../../supabase/functions/_shared/mercado-pago-contract";
import { MercadoPagoReportsPanel } from "./MercadoPagoReportsPanel";
import { StoreSalesReviewPanel } from "./StoreSalesReviewPanel";

export function MercadoPagoConnectionPanel({ entityId, onImported }: { entityId: string; onImported?: () => void }) {
  const [connection, setConnection] = useState<MercadoPagoConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setConnection(null);
    setError("");
    setBusy(false);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [entityId]);

  async function verify() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    setConnection(null);
    try {
      const result = await verifyMercadoPagoConnection(entityId, controller.signal);
      if (!controller.signal.aborted) setConnection(result);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "No se pudo verificar Mercado Pago.");
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false); }
    }
  }

  return <section className="accounting-mp-connection" aria-label="Mercado Pago API">
    <div className="accounting-panel-heading">
      <div><p>Mercado Pago</p><h2>Acceso API</h2><span>{busy ? "Verificando" : connection?.status === "verified" ? "Cuenta verificada" : connection?.status === "not_configured" ? "Configuracion privada pendiente" : "Sin verificar"}</span></div>
      <button className="ghost-button" type="button" disabled={busy} onClick={() => void verify()}><RefreshCw size={17} /> Comprobar acceso</button>
    </div>
    {error ? <p className="accounting-local-error" role="alert"><AlertTriangle size={16} />{error}</p> : null}
    {connection?.status === "verified" ? <div className="accounting-review-note accounting-mp-verified" role="status"><CheckCircle2 size={16} /><span>Cuenta {connection.account?.id} · Chile · Configuracion de reportes verificada</span></div> : null}
    {connection?.status === "not_configured" ? <p className="accounting-table-note" role="status">Credencial y cuenta autorizada: pendientes de configurar en el servidor.</p> : null}
    {connection?.reports ? <p className="accounting-table-note">Reporte anterior de operaciones: retiros {connection.reports.includesWithdrawals === true ? "incluidos" : connection.reports.includesWithdrawals === false ? "no incluidos" : "sin confirmar"}. La revisión de Liberaciones se consulta por separado.</p> : null}
    {connection ? <small>Consulta: {new Date(connection.checkedAt).toLocaleString("es-CL", { timeZone: "America/Santiago" })}</small> : null}
    <StoreSalesReviewPanel key={entityId} entityId={entityId} />
    <MercadoPagoReportsPanel entityId={entityId} onImported={onImported} />
  </section>;
}
