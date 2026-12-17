import type { AccountingBankTransaction, AccountingBootstrap, AccountingCheck } from "../../types/accounting";

export function checkPostingState(check: AccountingCheck, historical = false) {
  if (check.status === "replaced" && check.metadata?.transfer_replacement) return { label: "Reemplazado por transferencia" };
  if (!check.import_batch_id && check.status === "replaced" && check.metadata?.represented_by) return { label: "Respaldo de cheque Facto" };
  if (!check.import_batch_id) return { label: "Registro manual" };
  if (check.status === "collected" && check.bank_evidence_status === "matched") return { label: "Banco conciliado" };
  if (!check.receipts || check.bank_evidence_status !== "pending" ||
      !Array.isArray(check.metadata?.allocations) || check.metadata.allocations.length !== 1 ||
      !(check.metadata.allocations[0]?.source_document_id || (historical && check.receivable_id &&
        check.receivable_id === check.metadata.allocations[0]?.receivable_id && check.receipts.length === 1)) ||
      !((check.status === "portfolio" && check.source_status === "Activo") ||
        (check.status === "deposited" && check.source_status === "Inactivo"))) return { label: "Revisar vínculo" };
  if (!check.receipts.length) return { label: "Sin aplicación vinculada", action: "receipt" as const };
  const [receipt] = check.receipts;
  if (check.receipts.length !== 1 || receipt.status !== "confirmed" || receipt.entry?.status !== "posted" ||
      Number(receipt.amount_clp) !== Number(check.amount_clp)) return { label: "Revisar asiento" };
  return { label: "Asiento " + receipt.entry.entry_number, received: receipt.allocated_on,
    action: check.status === "deposited" ? "deposit" as const : undefined };
}

export function checkDepositCandidates(rows: AccountingBankTransaction[], check: AccountingCheck, from: string, to: string) {
  return rows.filter(row => row.bank_account_id === check.settlement_bank_account_id &&
    row.transaction_date >= from && row.transaction_date <= to && row.currency === "CLP" &&
    row.reconciliation_status === "unmatched" && Number(row.amount_clp) === Number(check.amount_clp) &&
    Number(row.credit) === Number(check.amount_clp) && Number(row.debit) === 0 &&
    String(row.metadata?.classification_locked) !== "true" && /dep[oó]sito.*(document|cheque)/i.test(row.description));
}

// Ceiling for manually identified partial deposits, never a matching tolerance.
export const maxLegacyRemainder = 301;

export function legacyCheckCandidates(data: Pick<AccountingBootstrap, "bankAccounts" | "bankTransactions" | "receivables">,
  check: AccountingCheck, from: string, today: string, remainder = 0) {
  if (!Number.isSafeInteger(remainder) || remainder < 0 || remainder > maxLegacyRemainder) return [];
  const old = data.bankAccounts.find(a => a.id === check.settlement_bank_account_id);
  const ar = data.receivables.find(r => r.id === check.receivable_id);
  const until = check.facto_collected_on;
  if (!old || old.active || old.account_number_masked !== "Pendiente cartola Facto" || old.institution !== "BancoEstado" ||
      old.currency !== "CLP" || !until || until > today || !ar || ar.document_number !== checkInvoiceNumbers(check)) return [];
  const clean = (rut?: string | null) => rut?.toUpperCase().replace(/[^0-9K]/g, "") || "";
  const rut = clean(ar.customer_tax_id);
  return data.bankTransactions.filter(t => {
    const bank = data.bankAccounts.find(b => b.id === t.bank_account_id);
    if (!bank?.active || bank.currency !== "CLP" || t.currency !== "CLP" || t.reconciliation_status !== "unmatched" ||
        t.transaction_date < from || t.transaction_date < check.received_on || t.transaction_date > until ||
        Number(t.debit) !== 0 || Number(t.credit) !== Number(t.amount_clp) || String(t.metadata?.classification_locked) === "true") return false;
    const delta = Number(t.credit) - Number(check.amount_clp);
    if (bank.institution === "Scotiabank") return !remainder && (delta === 0 || delta === 1) && rut.length >= 7 &&
      clean(/^TEF (\S+)/i.exec(t.description)?.[1]) === rut;
    return bank.institution === old.institution && bank.ledger_account_id === old.ledger_account_id &&
      delta === remainder && (!remainder || !!t.operation_number?.trim()) &&
      /dep[oó]sito.*(document|cheque)/i.test(t.description);
  });
}

export function reportedChecks(data: Pick<AccountingBootstrap, "checks" | "checkPortfolio">) {
  const report = data.checkPortfolio;
  if (!report?.batchId) return data.checks;
  if (!report.verified) return [];
  const ids = new Set(report.checkIds);
  return data.checks.filter(check => ids.has(check.id));
}

export function checkInstrumentDate(check: AccountingCheck) {
  // Facto's Fecha is the instrument date; Fecha Cobro is not its maturity.
  return check.import_batch_id ? check.received_on : check.due_on || check.received_on;
}

export function checkInvoiceNumbers(check: AccountingCheck) {
  const allocations = check.metadata?.allocations;
  const values = Array.isArray(allocations)
    ? allocations.map(value => value && typeof value === "object" ? String(value.source_document_number || "") : "")
    : [String(check.metadata?.source_document_number || "")];
  return [...new Set(values.filter(Boolean))].join(", ");
}
