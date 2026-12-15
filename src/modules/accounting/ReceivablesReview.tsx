import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import type { ReceivablesControl } from "../../../supabase/functions/accounting-center/receivables-control";
import { getReceivablesControl, reviewReceipt, postReceipt } from "../../lib/accountingApi";
import type { ActionViewProps } from "./AccountingCenterPage";
import type { Balance } from "../../lib/balance8";
import type { AccountingBootstrap } from "../../types/accounting";

const formatter = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 4 });
const money = (n: number) => Number.isFinite(n) ? formatter.format(n) : "Sin verificar";
const date = (iso: string) => iso.split("-").reverse().join("/");
const labels = { document: "Documentos", candidate: "Transferencias", bank: "Conciliaciones", check: "Cheques", balance: "Abonos" };

function comparison(control: ReceivablesControl) {
  const c = control.compared;
  if (!c) return "No hay un corte anual de Facto completo y verificado para comparar.";
  const gap = c.difference === 0 ? "Sin diferencia de totales; falta verificar cada imputación."
    : "El mayor es " + (c.difference > 0 ? "mayor" : "menor") + " en " + money(Math.abs(c.difference)) + ".";
  return "Al " + date(c.cutoff) + ": Clientes " + money(c.ledger) + " y cartera Facto " + money(c.amount)
    + " (" + c.count + " documentos). " + gap;
}

export function receivablesNote(balance: Balance, from: string, to: string, control: ReceivablesControl | null) {
  const title = "Clientes y documentos por cobrar";
  const row = balance.rows.find(r => r.classification === "receivables");
  if (!control || !row || control.from !== from || control.to !== to || control.account !== row.code
    || control.ledger !== balance.amount(row.values[2] - row.values[3])) {
    return { title, body: "Saldo contable, no cartera vigente. Sin comparación verificable para este período y versión del mayor." };
  }
  return { title, body: comparison(control) + " Los cheques y abonos informados no prueban el cobro bancario. Revisar por folio antes de ajustar." };
}

function ReceiptAction({ data, busy, runAction, id, folio, amount }: ActionViewProps & { id: string; folio: string; amount: number }) {
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof reviewReceipt>>["preview"]>();
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  const lock = useRef(false);
  if (!data.profile.permissions.includes("post") || !data.profile.permissions.includes("reconcile")) return null;
  async function review() {
    if (lock.current) return;
    lock.current = true;
    setWaiting(true);
    setError("");
    try {
      const { preview } = await reviewReceipt(data.entity.id, id);
      if (preview?.folio !== folio || preview.amount !== amount || !preview.reviewKey) throw new Error("Cambió el cobro. Actualiza la cartera.");
      setPreview(preview);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo verificar el cobro.");
    } finally { lock.current = false; setWaiting(false); }
  }
  async function confirm() {
    if (!preview || lock.current || busy) return;
    lock.current = true;
    setPreview(undefined);
    setWaiting(true);
    const completed = await runAction("receipt-review", async () => {
      const saved = await postReceipt(data.entity.id, id, preview.reviewKey);
      if (!saved.entryNumber || saved.amount !== amount || saved.folio !== folio)
        throw new Error("No se comprobó el resultado. Actualiza el mayor antes de repetir.");
    }, "Cobro contabilizado contra Clientes para la factura " + folio + ".");
    if (!completed) setError("Actualiza el mayor antes de repetir.");
  }
  return <div>
    {!preview ? <button type="button" className="secondary-button" disabled={waiting || Boolean(busy)} onClick={() => void review()}>Revisar cobro</button> :
      <div role="group" aria-label={"Cobro de factura " + folio}>
        <p>Factura {folio} · {date(preview.date)} · {money(amount)}</p>
        <p>Venta N.º {preview.saleEntry} · Banco N.º {preview.bankEntry}</p>
        <p>Debe {preview.debit} · Haber {preview.credit}</p>
        <button type="button" className="secondary-button" onClick={() => setPreview(undefined)}>Cancelar</button>
        <button type="button" className="primary-button" disabled={Boolean(busy)} onClick={() => void confirm()}>Contabilizar cobro</button>
      </div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function ReceivablesReview({ data, busy, runAction }: ActionViewProps) {
  const [result, setResult] = useState<{ source: AccountingBootstrap; value: ReceivablesControl | null }>();
  const [retry, setRetry] = useState(0);
  const [group, setGroup] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    getReceivablesControl(data.entity.id, abort.signal).then(value => {
      if (!abort.signal.aborted) setResult({ source: data, value });
    }).catch(() => {
      if (!abort.signal.aborted) setResult({ source: data, value: null });
    });
    return () => abort.abort();
  }, [data, retry]);
  const current = result?.source === data ? result.value : undefined;
  if (!current) return <div className="accounting-source-note" role="status">
    {current === null ? <>Control de Clientes no disponible. No se verificaron los saldos.
      <button type="button" className="secondary-button" title="Reintentar control de Clientes" aria-label="Reintentar control de Clientes"
        onClick={() => { setResult(undefined); setRetry(n => n + 1); }}><RefreshCw size={16} /></button></> : "Contrastando Clientes con Facto…"}
  </div>;
  const filtered = current.issues.filter(i => (!group || i.kind === group)
    && (i.folio + " " + i.detail).toLowerCase().includes(search.toLowerCase().trim()));
  return <section className="panel">
    <div className="accounting-panel-heading">
      <div><p>Clientes · {current.account}</p><h2>Control de cobranza</h2>
        <span>Saldo del mayor al {date(current.to)}: <strong>{money(current.ledger)}</strong></span>
      </div>
    </div>
    <p className="accounting-source-note">{comparison(current)}</p>
    {current.compared && current.compared.cutoff !== current.to && <p>Último corte aplicado: {date(current.compared.cutoff)}. Las operaciones posteriores quedan fuera de la comparación.</p>}
    <details>
      <summary>Partidas por revisar ({current.issues.length})</summary>
      <div className="accounting-filter-grid">
        <label>Tipo<select value={group} onChange={e => setGroup(e.target.value)}>
          <option value="">Todas las partidas</option>
          {Object.entries(labels).map(([key,label]) => <option key={key} value={key}>{label} ({current.issues.filter(i => i.kind === key).length})</option>)}
        </select></label>
        <label>Folio o detalle<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
      </div>
      <p>Importes de referencia, no sumables. Una factura puede tener varios controles pendientes.</p>
      {!filtered.length ? <p>No hay partidas para estos filtros.</p> : <div className="accounting-table-wrap">
        <table className="accounting-center-table"><thead><tr>
          <th>Folio</th><th>Fecha</th><th>Importe</th><th>Revisión</th><th>Detalle</th>
        </tr></thead><tbody>
          {filtered.map((issue,index) => <tr key={issue.kind + ":" + issue.folio + ":" + index}>
            <td data-label="Folio">{issue.folio}</td><td data-label="Fecha">{date(issue.date)}</td>
            <td data-label="Importe">{money(issue.amount)}</td><td data-label="Revisión"><strong>{labels[issue.kind]}</strong><br />{issue.detail}</td>
            <td data-label="Detalle">{issue.transactionId
              ? <Link to={"?view=reconcile&" + new URLSearchParams({ transaction: issue.transactionId, folio: issue.folio })}>Conciliar <ArrowUpRight size={14} /></Link>
              : issue.id ? <Link to={"?view=facto&document=" + encodeURIComponent(issue.id)}>Documento <ArrowUpRight size={14} /></Link>
              : <Link to="?view=checks">Cheques</Link>}
              {issue.reconciliationId && <ReceiptAction key={issue.reconciliationId} data={data} busy={busy} runAction={runAction}
                id={issue.reconciliationId} folio={issue.folio} amount={issue.amount} />}
            </td>
          </tr>)}
        </tbody></table>
      </div>}
    </details>
  </section>;
}
