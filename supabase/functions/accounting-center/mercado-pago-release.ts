import type { MercadoPagoReleaseReport, MercadoPagoReleaseReview, MercadoPagoReleaseRow } from "../_shared/mercado-pago-contract.ts";

export const RELEASE_COLUMNS = ["DATE", "SOURCE_ID", "RECORD_TYPE", "DESCRIPTION", "NET_CREDIT_AMOUNT", "NET_DEBIT_AMOUNT", "CURRENCY", "BALANCE_AMOUNT"];
type RecordValue = Record<string, unknown>;
const dayFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit" });
export function chileDay(instant: string) {
  const parts = dayFormatter.formatToParts(new Date(instant));
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-");
}
export async function releaseHash(value: string | Uint8Array) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value)))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function cents(value: unknown): number {
  const raw = String(value ?? "").trim();
  if (!/^-?\d{1,13}(?:\.\d{1,2})?$/.test(raw)) throw new Error("Importe ausente o formato no verificable.");
  const amount = Math.round(Number(raw) * 100);
  if (!Number.isSafeInteger(amount)) throw new Error("Importe fuera del rango verificable.");
  return amount;
}
function instant(value: unknown): string {
  const text = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(text) || !Number.isFinite(Date.parse(text))) {
    throw new Error("Fecha sin zona horaria verificable.");
  }
  return new Date(text).toISOString();
}

// All amounts are available-balance events, not revenue/expense classifications.
export async function analyzeReleaseRecords(records: RecordValue[], report: MercadoPagoReleaseReport): Promise<Omit<MercadoPagoReleaseReview, "checkedAt" | "hash" | "evidencePath" | "comparison">> {
  if (records.length < 2 || records.length > 50000) throw new Error("Reporte vacio, truncado o demasiado grande.");
  const errors: string[] = [];
  const rows: MercadoPagoReleaseRow[] = [];
  const warnings = ["Lectura del dinero disponible, no del patrimonio total. Las reservas no son gastos.", "Comisiones informativas incluidas en el neto: no se descuentan dos veces.", "Retiro o transferencia no acredita gasto ni identifica por si solo una cuenta propia."];
  let opening = 0, closing = 0, running = 0, credits = 0, debits = 0, initialCount = 0, totalCount = 0, controlRows = 0;
  let lastInstant = -Infinity;
  const seen = new Set<string>();
  const groups = new Map<string, { description: string; count: number; credits: number; debits: number }>();
  const begin = Date.parse(report.beginDate), end = Date.parse(report.endDate);
  if (!Number.isFinite(begin) || !Number.isFinite(end) || end < begin || report.currency !== "CLP") throw new Error("Periodo o moneda del reporte no verificable.");
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    const rowNumber = i + 2;
    try {
      const type = String(record.RECORD_TYPE || "");
      const credit = cents(record.NET_CREDIT_AMOUNT), debit = cents(record.NET_DEBIT_AMOUNT);
      if (credit < 0 || debit < 0 || (credit > 0 && debit > 0)) throw new Error("Debito/credito incompatible.");
      if (type === "initial_available_balance") {
        initialCount++; controlRows++;
        if (i !== 0 || Date.parse(instant(record.DATE)) !== begin) throw new Error("Saldo inicial no coincide con el comienzo declarado.");
        opening = credit - debit; running = opening;
        if (cents(record.BALANCE_AMOUNT) !== opening) throw new Error("Saldo inicial inconsistente.");
      } else if (type === "total") {
        totalCount++; controlRows++;
        if (i !== records.length - 1) throw new Error("Total no es la ultima fila: reporte ambiguo.");
        // Provider totals expose closing balance in net credit/debit, not BALANCE_AMOUNT (often 0).
        closing = credit - debit;
      } else if (type === "available_balance") {
        controlRows++;
        const time = Date.parse(instant(record.DATE));
        if (time < begin || time > end + 999) throw new Error("Control de retiro fuera del periodo.");
        if (!/^(pre|pos|post)_payout_/.test(String(record.DESCRIPTION))) throw new Error("Control de saldo desconocido.");
        if (cents(record.BALANCE_AMOUNT) !== running) throw new Error("Saldo de control no cuadra con los movimientos.");
      } else if (type === "release") {
        if (initialCount !== 1 || totalCount !== 0) throw new Error("Movimiento fuera de los saldos de apertura/cierre.");
        const timestamp = instant(record.DATE), time = Date.parse(timestamp);
        if (time < begin || time > end + 999 || time < lastInstant) throw new Error("Movimiento fuera del periodo o desordenado.");
        lastInstant = time;
        if (String(record.CURRENCY) !== "CLP") throw new Error("Moneda distinta de CLP o no informada.");
        const sourceId = String(record.SOURCE_ID || "").trim(), description = String(record.DESCRIPTION || "").trim();
        if (!sourceId || sourceId.length > 255 || !/^[a-zA-Z0-9_-]{1,100}$/.test(description)) throw new Error("Identidad de movimiento incompleta.");
        if (credit === 0 && debit === 0) throw new Error("Movimiento sin impacto: requiere revision.");
        running += credit - debit; credits += credit; debits += debit;
        if (![running, credits, debits].every(Number.isSafeInteger)) throw new Error("Totales fuera del rango verificable.");
        const balance = cents(record.BALANCE_AMOUNT);
        if (balance !== running) errors.push(`Fila ${rowNumber}: saldo acumulado no coincide.`);
        // One SOURCE_ID can have a payment, hold, release, refund and withdrawal.
        const eventKey = await releaseHash(JSON.stringify([report.userId, report.accountId, timestamp, sourceId, description, credit, debit, String(record.METADATA || "")]));
        if (seen.has(eventKey)) errors.push(`Fila ${rowNumber}: evento indistinguible repetido; no se deduplica por importe.`);
        seen.add(eventKey);
        const kind = description.startsWith("reserve_") || description === "restriction" ? "reserve"
          : ["payout", "withdrawal"].includes(description) ? "withdrawal" : "movement";
        rows.push({ rowNumber, date: chileDay(timestamp), instant: timestamp, sourceId, description, credit: credit / 100, debit: debit / 100, amount: (credit - debit) / 100, balance: balance / 100, eventKey, kind, comparison: "new" });
        const group = groups.get(description) || { description, count: 0, credits: 0, debits: 0 };
        group.count++; group.credits += credit; group.debits += debit; groups.set(description, group);
      } else throw new Error("Tipo de registro desconocido.");
    } catch (error) { errors.push(`Fila ${rowNumber}: ${error instanceof Error ? error.message : "Registro no verificable."}`); }
  }
  if (initialCount !== 1 || totalCount !== 1) errors.push("Debe existir exactamente un saldo inicial y un total final.");
  const difference = opening + credits - debits - closing;
  if (difference !== 0) errors.push("Saldo inicial mas creditos menos debitos no coincide con el cierre.");
  return { report, opening: opening / 100, closing: closing / 100, credits: credits / 100, debits: debits / 100, difference: difference / 100,
    controlRows, rows, groups: [...groups.values()].map(group => ({ ...group, credits: group.credits / 100, debits: group.debits / 100 })),
    errors, warnings, balanced: errors.length === 0, previewOnly: true };
}

export function compareReleaseHistory(rows: MercadoPagoReleaseRow[], existing: RecordValue[]) {
  let duplicates = 0, review = 0;
  for (const row of rows) {
    const exact = existing.filter(item => (item.metadata as RecordValue | undefined)?.mercado_pago_event_key === row.eventKey);
    if (exact.length === 1 && String(exact[0].currency) === "CLP" && Number(exact[0].amount) === row.amount && String(exact[0].transaction_date) === row.date) {
      row.comparison = "duplicate"; duplicates++; continue;
    }
    // Old Excel TRANSACTION_ID is not assumed equivalent to API SOURCE_ID.
    const candidates = existing.filter(item => String(item.operation_number || "") === row.sourceId || String(item.reference || "") === row.sourceId
      || (String(item.transaction_date) === row.date && String(item.currency) === "CLP" && Number(item.amount) === row.amount));
    row.comparison = exact.length || candidates.length ? "review" : "new";
    if (row.comparison === "review") review++;
  }
  return { new: rows.length - duplicates - review, duplicate: duplicates, review, existing: existing.length };
}
