import type { MercadoPagoImportDecision, MercadoPagoImportPlan, MercadoPagoReleaseReview, MercadoPagoReleaseRow } from "../_shared/mercado-pago-contract.ts";
import { releaseHash } from "./mercado-pago-release.ts";

export const MP_RELEASE_PROFILE = "MERCADO_PAGO_RELEASE_V1";
type Row = Record<string, unknown>;
export type ReleaseImportContext = { entityId: string; bankAccountId: string; existing: Row[]; periods: Row[] };
const object = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const supported = new Set(["payment", "payout", "withdrawal", "refund", "cashback"]);
const isApi = (row: Row) => object(row.metadata).import_profile === MP_RELEASE_PROFILE;
const cents = (value: unknown) => Math.round(Number(value) * 100);

// Metadata is evidence, not identity: a regenerated report may enrich its metadata.
export async function releaseFingerprint(review: Pick<MercadoPagoReleaseReview, "report">, row: MercadoPagoReleaseRow) {
  return `mp-release:${await releaseHash(JSON.stringify([review.report.userId, review.report.accountId, row.instant, row.sourceId, row.description, cents(row.amount)]))}`;
}

export function sameReleaseTransaction(stored: Row, row: MercadoPagoReleaseRow, fingerprint: string, context: Pick<ReleaseImportContext, "entityId" | "bankAccountId">) {
  const metadata = object(stored.metadata);
  return stored.entity_id === context.entityId && stored.bank_account_id === context.bankAccountId
    && stored.fingerprint === fingerprint && isApi(stored) && metadata.mercado_pago_instant === row.instant
    && metadata.mercado_pago_description === row.description && stored.operation_number === row.sourceId
    && stored.transaction_date === row.date && stored.currency === "CLP" && Number(stored.exchange_rate) === 1
    && Number(stored.amount) === row.amount && Number(stored.amount_clp) === row.amount
    && Number(stored.debit) === row.debit && Number(stored.credit) === row.credit;
}

export async function planReleaseImport(review: MercadoPagoReleaseReview, context: ReleaseImportContext): Promise<MercadoPagoImportPlan> {
  const errors = [...review.errors];
  if (!review.balanced || review.difference !== 0 || review.report.currency !== "CLP" || review.report.status !== "enabled") errors.push("El reporte no acredita una lectura completa y cuadrada.");
  const legacy = context.existing.filter(row => !isApi(row));
  const legacyThrough = legacy.map(row => String(row.transaction_date)).sort().at(-1) || null;
  const counts: MercadoPagoImportPlan["counts"] = { new: 0, registered: 0, reserve: 0, historical: 0, review: 0, period: 0, unsupported: 0 };
  const items: MercadoPagoImportPlan["items"] = [];
  const seen = new Set<string>();
  let creditCents = 0, debitCents = 0;
  for (const row of review.rows) {
    const fingerprint = await releaseFingerprint(review, row);
    if (seen.has(fingerprint)) errors.push(`Fila ${row.rowNumber}: identidad de evento ambigua.`);
    seen.add(fingerprint);
    const exact = context.existing.filter(stored => stored.fingerprint === fingerprint || object(stored.metadata).mercado_pago_event_key === row.eventKey);
    let decision: MercadoPagoImportDecision;
    if (exact.length) {
      decision = exact.length === 1 && sameReleaseTransaction(exact[0], row, fingerprint, context) ? "registered" : "review";
      if (decision === "review") errors.push(`Fila ${row.rowNumber}: registro API existente con datos diferentes.`);
    } else if (row.kind === "reserve") decision = "reserve";
    else if (legacyThrough && row.date <= legacyThrough) decision = "historical";
    else if (context.existing.some(stored => String(stored.operation_number || "") === row.sourceId || String(stored.reference || "") === row.sourceId
      || (stored.transaction_date === row.date && stored.currency === "CLP" && Number(stored.amount) === row.amount))) decision = "review";
    else if (!supported.has(row.description)) decision = "unsupported";
    else {
      const periods = context.periods.filter(period => row.date >= String(period.starts_on) && row.date <= String(period.ends_on));
      decision = periods.length === 1 && periods[0].status === "open" ? "new" : "period";
    }
    counts[decision]++;
    if (decision === "new") { creditCents += cents(row.credit); debitCents += cents(row.debit); }
    items.push({ eventKey: row.eventKey, fingerprint, rowNumber: row.rowNumber, decision });
  }
  const snapshot = context.existing.map(row => [row.id, row.transaction_date, row.amount, row.currency, row.operation_number, row.reference, row.fingerprint, row.reconciliation_status, object(row.metadata).mercado_pago_event_key, row.updated_at]).sort((a,b) => String(a[0]).localeCompare(String(b[0])));
  const key = await releaseHash(JSON.stringify([MP_RELEASE_PROFILE, context.entityId, context.bankAccountId, review.hash, review.report, items, errors, snapshot,
    context.periods.map(row => [row.id, row.starts_on, row.ends_on, row.status]).sort((a,b) => String(a[0]).localeCompare(String(b[0])))]));
  return { key, bankAccountId: context.bankAccountId, legacyThrough, items, counts, credits: creditCents / 100, debits: debitCents / 100, errors };
}

export function buildReleaseTransactions(review: MercadoPagoReleaseReview, plan: MercadoPagoImportPlan, entityId: string, batchId: string, actorId: string): Row[] {
  if (plan.errors.length) throw new Error("El reporte no permite registrar movimientos.");
  return plan.items.filter(item => item.decision === "new").map(item => {
    const row = review.rows.find(value => value.eventKey === item.eventKey);
    if (!row) throw new Error("La previsualizacion cambio.");
    return { entity_id: entityId, bank_account_id: plan.bankAccountId, import_batch_id: batchId,
      transaction_date: row.date, description: `Mercado Pago ${row.description} - ${row.sourceId}`,
      operation_number: row.sourceId, reference: `MP ${review.report.id}`, debit: row.debit, credit: row.credit,
      amount: row.amount, amount_clp: row.amount, currency: "CLP", exchange_rate: 1, balance: null,
      fingerprint: item.fingerprint, reconciliation_status: "unmatched",
      metadata: { import_profile: MP_RELEASE_PROFILE, mercado_pago_event_key: row.eventKey,
        mercado_pago_instant: row.instant, mercado_pago_description: row.description, mercado_pago_report_id: review.report.id,
        mercado_pago_user_id: review.report.userId, mercado_pago_account_id: review.report.accountId,
        evidence_sha256: review.hash, evidence_path: review.evidencePath, source_row: row.rowNumber,
        source_file_name: review.report.fileName, approved_by: actorId, manual_reconciliation_required: true,
        posting_policy: "unclassified_bank_movement_no_automatic_journal", net_includes_fees: true } };
  });
}

export function verifyReleaseTransactions(review: MercadoPagoReleaseReview, plan: MercadoPagoImportPlan, context: ReleaseImportContext) {
  for (const item of plan.items.filter(item => item.decision === "new" || item.decision === "registered")) {
    const row = review.rows.find(value => value.eventKey === item.eventKey)!;
    const saved = context.existing.filter(value => value.fingerprint === item.fingerprint);
    if (saved.length !== 1 || !sameReleaseTransaction(saved[0], row, item.fingerprint, context)) throw new Error("No se pudo verificar cada movimiento guardado. Revisa el lote antes de repetir.");
  }
}
