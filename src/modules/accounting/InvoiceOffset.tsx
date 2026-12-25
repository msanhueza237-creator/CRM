import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, X } from "lucide-react";
import { supabase } from "../../lib/supabase";
import type { AccountingPayable } from "../../types/accounting";
import type { ActionViewProps } from "./AccountingCenterPage";

const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
const rut = (id: string | null) => (id ?? "").toUpperCase().replace(/[.\s-]/g, "");
type Review = {
  sale: string; purchase: string; date: string; amount: number; issue: string;
  assetPurchase: boolean; net: number; vat: number; key?: string; entry?: number;
};
type Props = ActionViewProps & { purchase: AccountingPayable };

export function InvoiceOffset(props: Props) {
  const { data, purchase, busy } = props;
  const [open, setOpen] = useState(false);
  const amount = Number(purchase.balance_clp);
  const id = rut(purchase.supplier_tax_id);
  if (data.profile.role !== "administrador" || !["post", "reconcile"].every(k => data.profile.permissions.includes(k))
      || !id || !amount || purchase.currency !== "CLP" || Number(purchase.reported_balance_clp) !== amount) return null;
  const sales = data.receivables.filter(r => r.currency === "CLP" && rut(r.customer_tax_id) === id &&
    Number(r.balance_clp) === amount && Number(r.reported_balance_clp) === amount);
  if (!sales.length) return null;
  return <div className="check-posting">
    <button className="ghost-button" type="button" disabled={!!busy} onClick={() => setOpen(true)}>
      <ArrowLeftRight size={16} />Compensar con venta
    </button>
    {open && createPortal(<OffsetDialog {...props} sales={sales} close={() => setOpen(false)} />, document.body)}
  </div>;
}

function OffsetDialog({ data, purchase, sales, busy, runAction, close }: Props & {
  sales: Props["data"]["receivables"]; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected,setSelected] = useState("");
  const [date,setDate] = useState("");
  const [proof,setProof] = useState("");
  const [vat,setVat] = useState("");
  const [equipment,setEquipment] = useState(false);
  const [review,setReview] = useState<Review>();
  const [pending,setPending] = useState(false);
  const [error,setError] = useState("");
  const disabled = pending || !!busy;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
  const sale = sales.find(r => r.id === selected);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  async function request(key?: string) {
    if (!supabase || !sale) throw Error("Selecciona una venta vigente y revisa la conexión.");
    const { data: result, error: failure } = await supabase.rpc("accounting_invoice_offset", {
      p_entity: data.entity.id, p_receivable: selected, p_payable: purchase.id, p_date: date,
      p_proof: proof.trim(), p_vat: equipment ? vat.trim() : "", p_confirm: !!key, p_key: key ?? null,
    });
    if (failure?.code === "P0001") throw Error(failure.message);
    const row = result as Review;
    if (failure || !row || row.sale !== sale.document_number || row.purchase !== purchase.document_number ||
        row.amount !== Number(purchase.balance_clp) || row.date !== date || (key ? !row.entry : !row.key))
      throw Error("No se pudo comprobar la operación. Actualiza los saldos antes de volver a intentarlo.");
    return row;
  }
  async function preview() {
    if (disabled || review) return;
    setPending(true); setError("");
    try { setReview(await request()); }
    catch (e) { setError(e instanceof Error ? e.message : "No fue posible revisar el cruce."); }
    finally { setPending(false); }
  }
  async function confirm() {
    if (!review?.key || disabled) return;
    setPending(true);
    await runAction("invoice-offset", () => request(review.key),
      "Compra " + review.purchase + " y venta " + review.sale + " compensadas en CRM. Sin movimientos de banco ni caja.");
    close();
  }
  return <dialog ref={dialog} className="accounting-center-page accounting-modal check-review" aria-labelledby="offset-title"
    onCancel={e => { e.preventDefault(); if (!disabled) close(); }}>
    <div className="accounting-modal-heading">
      <div><p>Compensación sin banco</p><h2 id="offset-title">Compra {purchase.document_number} · {money.format(purchase.balance_clp)}</h2>
        <span>{purchase.supplier_name} · {purchase.supplier_tax_id} · {purchase.issued_on}</span></div>
      <button type="button" className="icon-button" aria-label="Cerrar" onClick={close} disabled={disabled}><X size={18}/></button>
    </div>
    <form onSubmit={e => { e.preventDefault(); void preview(); }}>
      <div className="accounting-form-grid">
        <label className="wide">Factura de venta
          <select required value={selected} disabled={disabled || !!review} onChange={e => setSelected(e.target.value)}>
            <option value="">Seleccionar venta</option>
            {sales.map(r => <option key={r.id} value={r.id}>{r.document_number} · {r.issued_on} · {money.format(r.balance_clp)}</option>)}
          </select>
        </label>
        <label className="wide">Fecha del acuerdo
          <input type="date" required value={date} disabled={disabled || !!review} max={today}
            min={sale && sale.issued_on > purchase.issued_on ? sale.issued_on : purchase.issued_on} onChange={e => setDate(e.target.value)}/>
        </label>
        <label className="wide">Respaldo del acuerdo
          <input required minLength={12} maxLength={240} disabled={disabled || !!review} value={proof} onChange={e => setProof(e.target.value)}/>
        </label>
        <label className="wide accounting-check-option">
          <input type="checkbox" disabled={disabled || !!review} checked={equipment} onChange={e => setEquipment(e.target.checked)}/>
          Compra sin asiento: equipo de climatización para uso propio, con IVA crédito verificado
        </label>
        {equipment && <label className="wide">Referencia del registro de compras e IVA
          <input required minLength={12} maxLength={240} disabled={disabled || !!review} value={vat} onChange={e => setVat(e.target.value)}/>
        </label>}
      </div>
      {error && <p role="alert" className="notice-banner error">{error}</p>}
      {review && <div className="check-posting-preview" role="status">
        <strong>Compra {review.purchase} del {review.issue} / Venta {review.sale} del {sale?.issued_on}</strong>
        {review.assetPurchase && <span>{review.issue} · Equipo: {money.format(review.net)} · IVA crédito: {money.format(review.vat)} · Proveedores: {money.format(review.amount)}</span>}
        <strong>{review.date} · Debe Proveedores / Haber Clientes · {money.format(review.amount)}</strong>
        <span>Saldo CRM de ambas facturas: $0. Sin movimiento bancario. Facto conserva su último corte.</span>
      </div>}
      <div className="accounting-modal-actions">
        <button type="button" className="ghost-button" disabled={disabled} onClick={review ? () => setReview(undefined) : close}>{review ? "Volver" : "Cancelar"}</button>
        {review ? <button type="button" key="confirm" className="primary-button" disabled={disabled} onClick={() => void confirm()}>
          {review.assetPurchase ? "Contabilizar compra y compensar" : "Confirmar compensación"}
        </button> : <button type="submit" key="review" className="primary-button" disabled={disabled || !sale}>Previsualizar</button>}
      </div>
    </form>
  </dialog>;
}
