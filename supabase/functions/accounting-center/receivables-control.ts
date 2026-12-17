import { analyzeFactoReceivablesSnapshot } from "./facto-receivables.ts";
import { extractChileanTaxIds, normalizeChileanTaxId } from "./reconciliation-engine.ts";

type Row = Record<string, unknown>;
type Input = {
  from: string; to: string; account: string; snapshot: Row;
  documents: Row[]; lines: Row[]; links: Row[]; checks: Row[]; receivables: Row[]; deposits: Row[];
  bridgeLines?: Row[];
};

const rows = (value: unknown): Row[] => Array.isArray(value) ? value : [];
const object = (value: unknown) => (value ?? {}) as Row;
const rut = normalizeChileanTaxId;
const clp = (v: unknown) => v != null && String(v).trim() !== "" && Number.isSafeInteger(Number(v)) && Number(v) >= 0;
const amount = (row: Row) => Math.round((Number(row.debit_clp) - Number(row.credit_clp)) * 10000);
const entry = (row: Row) => object(row.accounting_journal_entries);
const ledgerSum = (lines: Row[]) => lines.reduce((value, line) => value + amount(line), 0) / 10000;

export function checkSources(check: Row) {
  return rows(object(check.metadata).allocations);
}

export function buildReceivablesControl(input: Input) {
  const { from, to, account, snapshot, documents, lines, links, checks, receivables } = input;
  const review = analyzeFactoReceivablesSnapshot(snapshot);
  const cutoff = review.asOf;
  const docs = new Map(documents.map(doc => [String(doc.id), doc]));
  const ar = new Map(receivables.map(row => [String(row.id), row]));
  const open = new Map<string, number>();
  let covered = Boolean(cutoff && cutoff >= from && cutoff <= to && review.authoritative
    && snapshot.coverage_from === from && clp(snapshot.documents) && clp(snapshot.observed_amount)
    && rows(snapshot.documents_detail).length === review.documentCount);
  for (const row of review.details) {
    const matches = documents.filter(doc => doc.document_type === row.document_type
      && doc.folio && doc.folio === String(row.document_number) && doc.issued_on === row.issued_on
      && doc.currency === "CLP" && row.currency === "CLP" && String(doc.issued_on) <= String(cutoff)
      && rut(row.tax_id) && rut(doc.counterpart_tax_id) === rut(row.tax_id)
      && clp(row.original_amount) && Number(doc.total_clp) === Number(row.original_amount)
      && (!row.document_id || String(doc.external_id) === String(row.document_id)));
    if (matches.length !== 1 || open.has(String(matches[0].id)) || !clp(row.observed_amount)
      || !clp(row.reported_paid_amount) || Number(row.observed_amount) + Number(row.reported_paid_amount) !== Number(row.original_amount)) {
      covered = false;
      continue;
    }
    open.set(String(matches[0].id), Number(row.observed_amount));
  }
  if ([...open.values()].reduce((a,b) => a + b, 0) !== review.amountClp) covered = false;

  const lastAdjustment = lines.filter(line => entry(line).status === "posted"
    && String(entry(line).idempotency_key).startsWith("facto-current-state:"))
    .map(line => String(entry(line).entry_date)).sort().reverse()[0] ?? null;
  const movements = new Map<string, Row[]>();
  const reconciliationKeys = new Map<string, Row[]>();
  for (const line of lines) {
    const journal = entry(line);
    if (!Number.isSafeInteger(amount(line)) || !journal.entry_date) throw new Error("Línea de Clientes incompleta.");
    for (const [map, key] of [[movements, journal.source_document_id], [reconciliationKeys, journal.idempotency_key]] as const) {
      if (!key) continue;
      const bucket = map.get(String(key)) ?? [];
      bucket.push(line);
      map.set(String(key), bucket);
    }
  }

  const issues: { kind: "document" | "bank" | "check" | "balance" | "candidate"; id: string; folio: string;
    date: string; amount: number; detail: string; transactionId?: string; reconciliationId?: string }[] = [];
  const checkDocs = new Set<string>();
  for (const check of checks) {
    const allocations = checkSources(check);
    if (check.receivable_id) checkDocs.add(String(ar.get(String(check.receivable_id))?.source_document_id));
    for (const allocation of allocations) {
      const id = String(allocation.source_document_id || ar.get(String(allocation.receivable_id))?.source_document_id || "");
      checkDocs.add(id);
      if (check.bank_evidence_status === "matched" || !["portfolio","deposited"].includes(String(check.status))) continue;
      const doc = docs.get(id);
      issues.push({ kind: "check", id: doc ? id : "", folio: String(doc?.folio || allocation.source_document_number || "Sin vínculo"),
        date: String(check.due_on || check.received_on || ""), amount: Number(allocation.amount_clp),
        detail: "Cheque " + check.check_number + (check.status === "portfolio" ? " en cartera" : " depositado") + " sin cotejo bancario. No sumar como transferencia." });
    }
  }

  for (const link of links) {
    const rec = object(link.accounting_reconciliations);
    const bank = object(rec.accounting_bank_transactions);
    const posted = reconciliationKeys.get("bank-reconciliation:" + rec.id) ?? [];
    if (posted.length === 1 && entry(posted[0]).status === "posted"
      && -ledgerSum(posted) === Number(rec.matched_amount_clp)) continue;
    const receivable = ar.get(String(link.target_id));
    const id = String(receivable?.source_document_id || "");
    const before = lastAdjustment && String(receivable?.issued_on || "") <= lastAdjustment;
    // An advance already absorbed by a Facto cut clears the bridge, never Clientes twice.
    if (before && !posted.length && id && bank.id && rec.id && Number(link.allocated_amount_clp) === Number(rec.matched_amount_clp)) {
      const credits = input.bridgeLines?.filter(l => entry(l).idempotency_key === "bank-reconciliation:" + rec.id);
      if (credits?.length === 1) {
        const [credit] = credits;
        const meta = object(credit.metadata);
        const journal = entry(credit);
        if (journal.status === "posted" && journal.source_document_id === id && meta.bank_transaction_id === bank.id &&
          meta.snapshot_id && meta.deposit_group && -ledgerSum(credits) === Number(rec.matched_amount_clp) &&
          lines.some(l => entry(l).id === meta.snapshot_id && entry(l).status === "posted" && amount(l) < 0 &&
            entry(l).entry_date === journal.entry_date && String(entry(l).idempotency_key).startsWith("facto-current-state:")) &&
          checks.some(c => object(c.metadata).deposit_group === meta.deposit_group && c.receivable_id === link.target_id &&
            c.bank_evidence_status === "matched" && c.status === "collected")) continue;
      }
    }
    issues.push({ kind: "bank", id: docs.has(id) ? id : "", folio: String(receivable?.document_number || "Sin vínculo"),
      date: String(bank.transaction_date), amount: Number(link.allocated_amount_clp),
      reconciliationId: covered && !open.has(id) && !posted.length && !before && !checkDocs.has(id) && docs.has(id) ? String(rec.id) : undefined,
      detail: posted.length ? "Asiento reversado o monto distinto. Revisar el mayor."
        : before ? "Conciliación previa al ajuste global o factura incluida en su período. Verificar antes de rebajar."
        : checkDocs.has(id) ? "Conciliación y cheque para la misma factura. Validar si corresponden al mismo cobro."
        : "Conciliación sin abono identificado por su clave en Clientes. Revisar la cuenta transitoria." });
  }

  // A unique amount and taxpayer identify a review candidate, not a confirmed payment.
  const deposits = new Map<string, Row[]>();
  const matchKey = (id: string, value: unknown) => id + ":" + Number(value);
  for (const deposit of input.deposits) {
    const ids = extractChileanTaxIds(deposit.description);
    if (deposit.reconciliation_status !== "unmatched" || deposit.currency !== "CLP" || !clp(deposit.amount_clp) || deposit.locked === true
      || ids.length !== 1 || !/\b(tef|transf|transferencia)\b/i.test(String(deposit.description))) continue;
    const key = matchKey(ids[0], deposit.amount_clp);
    const matches = deposits.get(key) ?? [];
    matches.push(deposit);
    deposits.set(key, matches);
  }
  const invoices = documents.filter(row => row.document_type === "sales_invoice");
  const noteFolios = new Set(documents.filter(row => row.document_type === "sales_credit_note")
    .flatMap(row => rows(row.references).map(ref => String(ref.reference_number))));
  for (const doc of documents) {
    const id = String(doc.id);
    const note = doc.document_type === "sales_credit_note";
    const linked = movements.get(id) ?? [];
    const gross = Number(doc.total_clp);
    const booked = linked.filter(line => entry(line).status === "posted" && (note ? amount(line) < 0 : amount(line) > 0));
    const fields = { id, folio: (note ? "NC " : "") + String(doc.folio || "Sin folio"), date: String(doc.issued_on) };
    const matches = deposits.get(matchKey(rut(doc.counterpart_tax_id), gross)) ?? [];
    const assigned = receivables.filter(r => r.source_document_id === id);
    if (doc.currency !== "CLP" || !clp(doc.total_clp) || !gross || doc.data_quality !== "validated") {
      issues.push({ ...fields, kind: "document", amount: gross, detail: "Revisar moneda, importe o validación antes de contabilizar." });
    } else if (booked.length !== 1 || ledgerSum(booked) !== (note ? -gross : gross)) {
      issues.push({ ...fields, kind: "document", amount: gross, detail: linked.length
        ? "Movimiento reversado, repetido o distinto del total. Revisar, no duplicar."
        : note ? "Nota sin abono comercial identificado. Verificar factura de origen y aplicación." : "Sin cargo identificado en Clientes. Revisar asiento de venta." });
    } else if (doc.document_type === "sales_invoice" && matches.length === 1 && !checkDocs.has(id)
      && !noteFolios.has(String(doc.folio)) && !open.has(id) && covered && fields.date <= String(cutoff)
      && (!lastAdjustment || fields.date > lastAdjustment) && fields.date <= String(matches[0].transaction_date)
      && assigned.length <= 1 && assigned.every(r => Number(r.paid_amount_clp) === 0)
      && invoices.filter(r => rut(r.counterpart_tax_id) === rut(doc.counterpart_tax_id) && Number(r.total_clp) === gross).length === 1) {
      issues.push({ ...fields, kind: "candidate", amount: gross, date: String(matches[0].transaction_date),
        detail: assigned.length ? "Transferencia única por RUT e importe. Cotejar fecha y medio en Facto."
          : "Transferencia por RUT e importe, sin ficha de cobranza. Verificar el vínculo antes de aplicar.",
        transactionId: assigned.length ? String(matches[0].id) : undefined });
    } else if (covered && !note && open.has(id) && !checkDocs.has(id)) {
      const pending = open.get(id)!;
      const applied = gross - pending;
      if (applied > 0 && (assigned.length !== 1 || Number(assigned[0].paid_amount_clp) !== applied)) {
        issues.push({ ...fields, kind: "balance", amount: applied, detail: "Aplicado en Facto, distinto de las asignaciones del CRM. Verificar transferencias y notas." });
      }
    }
  }
  // A reported zero or an absent invoice is not evidence of collection.
  const through = covered ? lines.filter(line => String(entry(line).entry_date) <= String(cutoff)) : [];
  const compared = covered ? { cutoff: cutoff!, batchId: String(snapshot.source_batch_id || ""), amount: review.amountClp, count: open.size, ledger: ledgerSum(through),
    difference: Math.round((ledgerSum(through) - review.amountClp) * 10000) / 10000 } : null;
  return { from, to, account, ledger: ledgerSum(lines), compared, lastAdjustment, issues };
}

export type ReceivablesControl = ReturnType<typeof buildReceivablesControl>;

export function assertReceiptScope(targets: Row[], checks: Row[], lastAdjustment: string | null) {
  if (!targets.length || targets.some(t => !t.source_document_id || !t.issued_on))
    throw new Error("Falta identificar la factura vinculada al cobro.");
  if (lastAdjustment && targets.some(t => String(t.issued_on) <= lastAdjustment))
    throw new Error("La factura puede estar en una regularización anterior. Revisar antes de abonar Clientes.");
  if (checks.some(check => targets.some(t => check.receivable_id === t.id || checkSources(check).some(a =>
    a.receivable_id === t.id || a.source_document_id === t.source_document_id
    || (a.source_document_number && String(a.source_document_number) === String(t.document_number))))))
    throw new Error("Hay cheques vinculados a la factura. Revisar el depósito antes de abonar Clientes.");
}

export function receiptReview(rec: Row, target: Row, allocation: Row, invoice: Row, stage: Row, amountLinked: number,
  accounts: { client: string; suspense: string; bank: string }, cutoff: string) {
  const transaction = object(rec.accounting_bank_transactions);
  const taxIds = extractChileanTaxIds(transaction.description);
  const total = Number(rec.matched_amount_clp);
  const date = String(transaction.transaction_date);
  if (rec.status !== "confirmed" || transaction.reconciliation_status !== "matched" || transaction.currency !== "CLP"
    || !Number.isSafeInteger(total) || total <= 0 || total !== amountLinked || total !== Number(transaction.amount_clp)
    || object(transaction.metadata).classification_locked === true || !/\b(tef|transf|transferencia)\b/i.test(String(transaction.description))
    || taxIds.length !== 1 || taxIds[0] !== rut(target.customer_tax_id)
    || target.currency !== "CLP" || target.status !== "paid" || Number(target.original_amount_clp) !== total
    || !clp(target.reported_balance_clp) || Number(target.reported_balance_clp) !== 0 || Number(target.reported_paid_amount_clp) !== total
    || Number(target.paid_amount_clp) !== total || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || date < String(target.issued_on) || date > cutoff
    || allocation.status !== "confirmed" || allocation.bank_transaction_id !== transaction.id
    || allocation.receivable_id !== target.id || allocation.allocated_on !== date || allocation.check_id || allocation.journal_entry_id
    || Number(allocation.amount_clp) !== total)
    throw new Error("La transferencia no es un pago único verificado por RUT, fecha y monto. Revisar por separado.");
  function exactPair(j: Row, debit: string, credit: string) {
    const lines = rows(j.accounting_journal_lines);
    return j.status === "posted" && j.currency === "CLP" && lines.length === 2
      && lines.some(l => l.account_id === debit && Number(l.debit_clp) === total && Number(l.credit_clp) === 0)
      && lines.some(l => l.account_id === credit && Number(l.credit_clp) === total && Number(l.debit_clp) === 0);
  }
  if (new Set(Object.values(accounts)).size !== 3 || !accounts.bank || stage.entry_date !== date
    || !exactPair(stage, accounts.bank, accounts.suspense))
    throw new Error("El banco no tiene un único asiento vigente contra ingresos transitorios.");
  const charges = rows(invoice.accounting_journal_lines).filter(l => l.account_id === accounts.client);
  if (invoice.status !== "posted" || invoice.source_document_id !== target.source_document_id
    || invoice.entry_date !== target.issued_on || invoice.currency !== "CLP" || charges.length !== 1
    || Number(charges[0].debit_clp) !== total || Number(charges[0].credit_clp) !== 0)
    throw new Error("No se verificó el cargo original en Clientes.");
  const evidence = { folio: String(target.document_number), amount: total, date,
    bankEntry: Number(stage.entry_number), saleEntry: Number(invoice.entry_number) };
  return { ...evidence, reviewKey: JSON.stringify([evidence, rec.id, transaction.id, target.id,
    allocation.id, target.source_document_id, invoice.id, stage.id, accounts, target.reported_source_batch_id, cutoff]) };
}

export type ReceiptReview = ReturnType<typeof receiptReview>;
