import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ListChecks, X } from "lucide-react";
import { reviewGroup, type DepositGroup, type DepositReview } from "../../lib/accountingApi";
import type { AccountingBankTransaction, AccountingCheck } from "../../types/accounting";
import type { ActionViewProps } from "./AccountingCenterPage";
import { checkInvoiceNumbers, checkPostingState, reportedChecks } from "./checkPortfolio";

const clp = (v: number) => Number(v).toLocaleString("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
const day = (v: string) => v.split("-").reverse().join("/");
const operation = (tx: AccountingBankTransaction) => day(tx.transaction_date) + " · " + clp(tx.credit) + " · " +
  (tx.operation_number || tx.reference || tx.id.slice(0, 8));

function manualCopy(check: AccountingCheck, rows: AccountingCheck[]) {
  const matches = rows.filter(m => !m.import_batch_id && m.status === "portfolio" && m.bank_evidence_status === "pending" &&
    m.check_number === check.check_number && m.bank_name.trim().toLowerCase() === check.bank_name.trim().toLowerCase() &&
    Number(m.amount_clp) === Number(check.amount_clp) && m.due_on === check.received_on && !m.receipts?.length);
  return matches.length === 1 ? matches[0] : undefined;
}

export function GroupedCheckDeposit(props: ActionViewProps) {
  const [open, setOpen] = useState(false);
  const { profile, checkPortfolio } = props.data;
  if (!checkPortfolio?.verified || !checkPortfolio.batchId || profile.role !== "administrador" ||
    !["post", "reconcile"].every(p => profile.permissions.includes(p))) return null;
  return <>
    <button type="button" className="ghost-button" disabled={!!props.busy} onClick={() => setOpen(true)}>
      <ListChecks size={17} />Depósito agrupado
    </button>
    {open && createPortal(<GroupDialog key={props.data.entity.id + checkPortfolio.batchId}
      {...props} batch={checkPortfolio.batchId} close={() => setOpen(false)} />, document.body)}
  </>;
}

function GroupDialog({ data, busy, runAction, batch, close }: ActionViewProps & { batch: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [bankId, setBankId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [advanceId, setAdvanceId] = useState("");
  const [ack, setAck] = useState(false);
  const [proof, setProof] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<{ input: DepositGroup; result: DepositReview }>();
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const disabled = pending || !!busy;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
  const rows = data.bankTransactions.filter(t => t.reconciliation_status === "unmatched" && t.currency === "CLP" &&
    Number(t.credit) > 0 && Number(t.credit) === Number(t.amount_clp) && Number(t.debit) === 0 &&
    t.transaction_date <= today && String(t.metadata?.classification_locked) !== "true");
  const deposits = rows.filter(t => /dep[oó]sito.*(document|cheque)/i.test(t.description) &&
    data.bankAccounts.some(a => a.id === t.bank_account_id && a.active && /^banco\s*estado$/i.test(a.institution)));
  const tx = deposits.find(t => t.id === bankId);
  const choices = tx ? reportedChecks(data).flatMap(check => {
    const state = checkPostingState(check);
    if (check.settlement_bank_account_id !== tx.bank_account_id || check.status !== "deposited" ||
        Number(check.amount_clp) >= Number(tx.credit) || !state.action) return [];
    const manual = state.action === "receipt" ? manualCopy(check, data.checks) : undefined;
    const received = state.received || manual?.received_on;
    return received && received <= tx.transaction_date ? [{ check, manual }] : [];
  }) : [];
  const chosen = choices.filter(c => selected.includes(c.check.id));
  const prior = chosen.filter(c => c.manual);
  const historical = prior[0];
  const manual = historical?.manual;
  const invoice = historical && data.receivables.find(r => r.id === historical.check.receivable_id);
  const taxId = invoice?.customer_tax_id?.toUpperCase().replace(/[^0-9K]/g, "");
  const advances = invoice && taxId ? rows.filter(t => t.transaction_date <= invoice.issued_on &&
    /^(TEF|TRANSFERENCIA)/i.test(t.description) && t.description.toUpperCase().match(/\d{7,8}-[0-9K]/)?.[0].replace("-", "") === taxId &&
    Number(t.credit) + Number(historical.check.amount_clp) === Number(invoice.reported_paid_amount_clp)) : [];
  const sum = chosen.reduce((a, c) => a + Number(c.check.amount_clp), 0);
  const difference = Number(tx?.credit ?? 0) - sum;
  const ready = tx && !difference && selected.length === chosen.length && chosen.length >= 2 && chosen.length <= 20 &&
    proof.trim().length >= 8 && (!manual || (prior.length === 1 && ack && advances.some(t => t.id === advanceId)));

  async function preview() {
    if (!ready || disabled || review) return;
    const input: DepositGroup = {
      entityId: data.entity.id, batchId: batch, transactionId: bankId, evidence: proof.trim(), checkIds: selected,
      prior: manual ? { checkId: historical.check.id, manualId: manual.id, advanceId } : undefined,
    };
    setPending(true);
    setError("");
    try {
      const result = await reviewGroup(input, { preview: true });
      if (!result.reviewKey || result.applied || Number(result.amount) !== sum || result.items.length !== chosen.length ||
        !!result.prior !== !!manual || !chosen.every(({ check }) => result.items.some(i => i.id === check.id &&
          i.folio === checkInvoiceNumbers(check) && i.number === check.check_number && Number(i.amount) === Number(check.amount_clp))))
        throw new Error("El grupo cambió. Actualiza Cheques.");
      setReview({ input, result });
      dialog.current?.scrollTo(0, 0);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo verificar el depósito.");
    } finally { setPending(false); }
  }

  async function confirm() {
    if (disabled || !review?.result.reviewKey) return;
    const reviewKey = review.result.reviewKey;
    setPending(true);
    await runAction("group-deposit", async () => {
      const answer = await reviewGroup(review.input, { confirmed: true, reviewKey });
      if (!answer.applied || !answer.entryNumber) throw new Error("Revisa el mayor antes de repetir.");
    }, "Depósito agrupado conciliado. Se conservaron los movimientos de la cartola.");
    close();
  }

  const result = review?.result;
  const old = result?.prior;
  return <dialog ref={dialog} aria-labelledby="group-heading" className="accounting-center-page accounting-modal check-review check-group"
    onCancel={e => { e.preventDefault(); if (!disabled) close(); }}>
    <div className="accounting-modal-heading">
      <div><p>BancoEstado · Cheques</p><h2 id="group-heading">{result ? "Revisar conciliación" : "Depósito agrupado"}</h2></div>
      <button className="icon-button" disabled={disabled} onClick={close} aria-label="Cerrar"><X size={18} /></button>
    </div>
    {result ? <>
      <strong>{day(result.date)} · {clp(result.amount)}</strong>
      {result.items.map(i => <div key={i.id} className="group-line">
        <span>Cheque {i.number} · Factura {i.folio}<br />Recepción {day(i.received)} · Fecha cheque {day(i.instrument)}</span>
        <strong>{clp(i.amount)}</strong></div>)}
      {result.items.some(i => i.instrument > result.date) && <p className="accounting-inline-warning">Hay cheques fechados después del depósito. Verifica el respaldo antes de confirmar.</p>}
      {old && <div className="check-posting-preview">
        <strong>Factura {old.folio} · Auxiliar {clp(old.before)} → {clp(old.after)}</strong>
        <span>Anticipo del {day(old.advanceDate)}: {clp(old.advance)}. Aplicación al corte {day(old.date)}: debe 2.1.99 / haber 1.1.99.</span>
        <span>Recepción del {day(old.received)}: {clp(old.amount)}. Debe 1.1.11 / haber 1.1.99.</span>
        <span>El asiento {old.snapshot} ya ajustó Clientes. El registro manual del cheque {old.number} quedará como respaldo vinculado.</span>
      </div>}
      <div className="check-posting-preview"><strong>Depósito: debe 2.1.99 / haber 1.1.11 · {clp(result.amount)}</strong>
        <span>Sin nuevos movimientos en bancos, ventas ni en el mayor de Clientes.</span><span>{review?.input.evidence}</span>
      </div>
    </> : <fieldset disabled={disabled}>
      <label>Depósito en cartola
        <select value={bankId} onChange={e => { setBankId(e.target.value); setSelected([]); setAck(false); setAdvanceId(""); setError(""); setProof(""); }}>
          <option value="">{deposits.length ? "Seleccionar depósito" : "Sin depósitos disponibles"}</option>
          {deposits.map(t => <option key={t.id} value={t.id}>{operation(t)}</option>)}
        </select>
      </label>
      {tx && <><div className="group-choices">
        {!choices.length && <p>Sin cheques elegibles en el último informe.</p>}
        {choices.map(({ check, manual: copy }) => <label className="group-line" key={check.id}>
          <input type="checkbox" checked={selected.includes(check.id)} onChange={e => {
            setSelected(e.target.checked ? [...selected,check.id] : selected.filter(id => id !== check.id));
            setError(""); setAck(false); setAdvanceId("");
          }} />
          <span>N.º {check.check_number} · Factura {checkInvoiceNumbers(check)}<br />{check.customer_name} · {day(check.received_on)}{copy ? " · Registro manual" : ""}</span>
          <strong>{clp(check.amount_clp)}</strong>
        </label>)}
      </div>
      <div className="group-line" aria-live="polite"><strong>{chosen.length} cheques · {clp(sum)}</strong><span>Diferencia: {clp(difference)}</span></div>
      {prior.length > 1 ? <p role="alert">Solo se admite un registro manual por grupo.</p> : manual && <>
        <label>Anticipo separado · Factura {checkInvoiceNumbers(historical.check)}
          <select value={advanceId} onChange={e => { setAdvanceId(e.target.value); setAck(false); }}>
            <option value="">{advances.length ? "Seleccionar anticipo" : "Sin anticipo verificable"}</option>
            {advances.map(t => <option key={t.id} value={t.id}>{data.bankAccounts.find(a => a.id === t.bank_account_id)?.institution} · {operation(t)}</option>)}
          </select>
        </label>
        <label className="group-line"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} />
          <span>Confirmo el anticipo y que el registro manual de {manual.customer_name} del {day(manual.received_on)} corresponde al mismo cheque {manual.check_number} de {manual.bank_name}.</span></label>
      </>}
      <label>Respaldo del depósito y de las asignaciones
        <textarea value={proof} rows={2} maxLength={240} onChange={e => { setProof(e.target.value); setError(""); }} />
      </label></>}
    </fieldset>}
    {error && <p role="alert" className="notice-banner error">{error}</p>}
    <div className="accounting-modal-actions">
      <button type="button" disabled={disabled} className="ghost-button" onClick={result ? () => setReview(undefined) : close}>{result ? "Volver" : "Cancelar"}</button>
      {result ? <button key="confirm" type="button" className="primary-button" disabled={disabled} onClick={() => void confirm()}>Confirmar conciliación</button>
        : <button key="preview" type="button" className="primary-button" disabled={disabled || !ready} onClick={() => void preview()}>{pending ? "Revisando…" : "Previsualizar"}</button>}
    </div>
  </dialog>;
}
