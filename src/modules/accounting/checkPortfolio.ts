import type { AccountingBankTransaction, AccountingBootstrap, AccountingCheck } from "../../types/accounting";

export function checkPostingState(check: AccountingCheck) {
  if (!check.import_batch_id && check.status === "replaced" && check.metadata?.represented_by) return { label: "Respaldo de cheque Facto" };
  if (!check.import_batch_id) return { label: "Registro manual" };
  if (check.status === "collected" && check.bank_evidence_status === "matched") return { label: "Banco conciliado" };
  if (!check.receipts || check.bank_evidence_status !== "pending" ||
      !Array.isArray(check.metadata?.allocations) || check.metadata.allocations.length !== 1 ||
      !check.metadata.allocations[0]?.source_document_id ||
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
