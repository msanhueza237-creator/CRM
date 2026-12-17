import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardCheck, X } from "lucide-react";
import { reviewCheck, type CheckPostingInput, type CheckPostingReview } from "../../lib/accountingApi";
import type { AccountingCheck } from "../../types/accounting";
import type { ActionViewProps } from "./AccountingCenterPage";
import { checkDepositCandidates, checkInvoiceNumbers, checkPostingState, legacyCheckCandidates, maxLegacyRemainder } from "./checkPortfolio";

const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
type Props = ActionViewProps & { check: AccountingCheck };

export function CheckPosting(props: Props) {
  const { check, data, busy } = props;
  const [open, setOpen] = useState(false);
  const batch = data.checkPortfolio;
  const historical = batch?.batchId !== check.import_batch_id;
  const { label, action, received } = checkPostingState(check, historical);
  const allowed = action && batch?.verified && batch.batchId && (!historical || (action === "deposit" &&
    data.bankAccounts.some(a => a.id === check.settlement_bank_account_id && !a.active && a.account_number_masked === "Pendiente cartola Facto"))) &&
    data.profile.role === "administrador" && ["post", "reconcile"].every(p => data.profile.permissions.includes(p));
  return <div className="check-posting">
    <span>{label}</span>
    {allowed && <button type="button" className="ghost-button" disabled={!!busy} onClick={() => setOpen(true)}>
      <ClipboardCheck size={15} />{historical ? "Revisar abono histórico" : action === "receipt" ? "Revisar recepción" : "Revisar depósito"}
    </button>}
    {open && allowed && action && batch?.batchId && createPortal(
      <ReviewDialog {...props} key={check.id + batch.batchId + action + received} kind={action} batchId={batch.batchId}
        received={received} close={() => setOpen(false)} />, document.body)}
  </div>;
}

function ReviewDialog({ check, data, kind, received, batchId, busy, runAction, close }: Props & {
  kind: "receipt" | "deposit"; batchId: string; received?: string; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [date, setDate] = useState("");
  const [transaction, setTransaction] = useState("");
  const [remainder, setRemainder] = useState("");
  const [evidence, setEvidence] = useState("");
  const [review, setReview] = useState<CheckPostingReview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
  const historical = batchId !== check.import_batch_id;
  const candidates = !received ? [] : historical ? legacyCheckCandidates(data, check, received, today, Number(remainder))
    : checkDepositCandidates(data.bankTransactions, check, received, today);
  const selected = candidates.find(t => t.id === transaction);
  const replacement = historical && !!selected && /^TEF /i.test(selected.description);
  const partialDeposit = historical && !replacement && selected?.operation_number && Number(remainder) > 0
    ? { operation: selected.operation_number, remainder: Number(remainder) } : undefined;
  const receipt = kind === "receipt";
  const disabled = !!busy || pending;
  const common = { entityId: data.entity.id, checkId: check.id, batchId, evidence: evidence.trim() };
  const input: CheckPostingInput = receipt ? { ...common, kind: "receipt", receivedOn: date }
    : { ...common, kind: "deposit", transactionId: transaction, ...(historical ? { historical: true, replacement, partialDeposit } : {}) };
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function preview() {
    if (disabled) return;
    setPending(true);
    setError("");
    try {
      const result = await reviewCheck(input, { preview: true });
      if (!result.reviewKey || result.applied || result.number !== check.check_number ||
          result.kind !== kind || Number(result.amount) !== Number(check.amount_clp) ||
          (historical && (!selected || result.date !== selected.transaction_date || result.replacement !== replacement ||
            result.residual !== Number(selected.credit) - Number(check.amount_clp))) ||
          result.folio !== checkInvoiceNumbers(check)) throw new Error("Cheque actualizado. Vuelve a cargar el informe.");
      setReview(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo revisar el cheque.");
    } finally { setPending(false); }
  }

  async function confirm() {
    if (disabled || !review?.reviewKey) return;
    const reviewKey = review.reviewKey;
    setPending(true);
    await runAction("check-posting", async () => {
      const result = await reviewCheck(input, { confirmed: true, reviewKey });
      if (!result.applied || !result.entryNumber) throw new Error("Verifica el mayor antes de repetir.");
    }, "Cheque " + check.check_number + (receipt ? ": recepción contabilizada. Sin movimientos bancarios."
      : replacement ? ": reemplazo por transferencia registrado."
      : partialDeposit ? ": cheque conciliado. Quedan " + money.format(partialDeposit.remainder) + " sin asignar en el depósito."
      : ": depósito conciliado."));
    close();
  }

  return <dialog ref={dialog} className="accounting-center-page accounting-modal check-review" aria-labelledby="check-title"
    onCancel={e => { e.preventDefault(); if (!disabled) close(); }}>
    <div className="accounting-modal-heading">
      <div><p>{historical ? "Abono de cartola histórica" : receipt ? "Recepción en cartera" : "Conciliación de depósito"}</p>
        <h2 id="check-title">Cheque {check.check_number} · {money.format(check.amount_clp)}</h2>
        <span>{check.customer_name} · Factura {checkInvoiceNumbers(check)} · {check.bank_name}</span>
      </div>
      <button type="button" className="icon-button" disabled={disabled} aria-label="Cerrar" onClick={close}><X size={18}/></button>
    </div>
    <form onSubmit={e => { e.preventDefault(); if (!review) void preview(); }}>
      <div className="accounting-form-grid">
        {historical && !receipt && <label className="wide">Excedente bancario sin asignar (opcional, CLP)
          <input type="number" min={1} max={maxLegacyRemainder} step={1} placeholder="Sin excedente"
            value={remainder} disabled={disabled || !!review} onChange={e => {
              setRemainder(e.target.value); setTransaction(""); setEvidence(""); setError("");
            }}/>
        </label>}
        {receipt ? <label className="wide">Fecha efectiva de recepción según respaldo
          <input type="date" value={date} max={today} required disabled={disabled || !!review} onChange={e => setDate(e.target.value)}/>
        </label> : <label className="wide">{historical ? "Depósito o transferencia de reemplazo" : "Depósito individual en cartola"}
          <select value={transaction} disabled={disabled || !!review} required onChange={e => {
            setTransaction(e.target.value); setEvidence(""); setError("");
          }}>
            <option value="">{candidates.length ? "Seleccionar abono" : "Sin abono compatible en cartola"}</option>
            {candidates.map(t => <option key={t.id} value={t.id}>{t.transaction_date} · {money.format(t.credit)} · {t.description} · {t.operation_number || t.reference || t.id.slice(0,8)}</option>)}
          </select>
        </label>}
        {partialDeposit && <label className="wide" key={transaction}>
          <input type="checkbox" required disabled={disabled || !!review} />
          Confirmo el cheque en la operación {partialDeposit.operation}. Quedan {money.format(partialDeposit.remainder)} sin asignar.
        </label>}
        {replacement && <label className="wide" key={transaction}>
          <input type="checkbox" required disabled={disabled || !!review} />
          Confirmo que esta transferencia reemplazó al cheque y no fue un pago adicional.
        </label>}
        <label className="wide">{receipt ? "Referencia del comprobante de recepción" : replacement ? "Respaldo del reemplazo"
          : partialDeposit ? "Respaldo de la identificación del cheque y el excedente" : "Comprobante bancario que identifica el cheque"}
          <input required minLength={8} maxLength={240} value={evidence} disabled={disabled || !!review} onChange={e => setEvidence(e.target.value)}/>
        </label>
      </div>
      {error && <p role="alert" className="notice-banner error">{error}</p>}
      {review && <div className="check-posting-preview">
        <strong>{review.date} · Debe {review.debit} / Haber {review.credit} · {money.format(review.amount)}</strong>
        {review.before !== null && review.after !== null && <span>Clientes · Factura {review.folio}: {money.format(review.before)} → {money.format(review.after)}</span>}
        {review.createAuxiliary && <span>Se vinculará un auxiliar a la factura existente, sin crear otra venta.</span>}
        <span>{receipt ? "No registra efectivo ni abona el banco." : replacement ?
          "Cheque reemplazado por transferencia. No se registra como depositado." : partialDeposit ?
          "Solo se aplica el importe del cheque. No cambia el saldo bancario ni el de Clientes." :
          "Libera el depósito ya registrado. No vuelve a descontar Clientes."}</span>
        {!!review.residual && <strong>Quedan {money.format(review.residual)} sin asignar en el abono bancario.</strong>}
      </div>}
      <div className="accounting-modal-actions">
        <button type="button" className="ghost-button" disabled={disabled} onClick={review ? () => setReview(undefined) : close}>{review ? "Volver" : "Cancelar"}</button>
        {review ? <button key="confirm" type="button" className="primary-button" disabled={disabled} onClick={() => void confirm()}>
          {receipt ? "Confirmar recepción" : replacement ? "Confirmar reemplazo" : "Confirmar conciliación"}
        </button> : <button key="preview" type="submit" className="primary-button" disabled={disabled || evidence.trim().length < 8 || !(receipt ? date : transaction)}>
          {pending ? "Revisando…" : "Previsualizar asiento"}
        </button>}
      </div>
    </form>
  </dialog>;
}
