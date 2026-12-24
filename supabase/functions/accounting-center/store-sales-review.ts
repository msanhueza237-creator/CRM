import type { StoreSale } from "../_shared/store-sales-review.ts";
import { customerTaxId, validCustomerTaxId } from "../_shared/invoice-customers.ts";
import { chileDay } from "./mercado-pago-release.ts";

type Row = Record<string, unknown>;
const saleTypes = new Map([["sales_invoice", "Factura"], ["sales_receipt", "Boleta"],
  ["sales_exempt_invoice", "Factura exenta"], ["sales_exempt_receipt", "Boleta exenta"]]);

function pesos(value: unknown) {
  if (!/^\d+(\.\d+)?$/.test(String(value))) return null;
  const n = Math.round(Number(value));
  return n > 0 && Number.isSafeInteger(n) ? n : null;
}

// This is a review queue, never a posting decision. Only a unique candidate in
// both directions can leave the primary queue, and it remains visible for review.
export function reviewStoreSales(orders: Row[], docs: Row[], issuer: string, today: string, entries: Row[] = []): StoreSale[] {
  const byTotal = new Map<number, Row[]>();
  const invoices = new Map<string, Row>();
  const credits = new Set<string>();
  const journal = new Map<string, Set<string>>();
  for (const entry of entries) {
    // Existing manual reconciliation convention. A bare payment ID is not a DTE.
    const ref = /^TN (\d+) \/ F(\d+) \/ (\d+)$/.exec(String(entry.reference));
    if (!ref || entry.status !== "posted" || !String(entry.idempotency_key).startsWith("bank-reconciliation:")) continue;
    const key = ref[1] + ":" + ref[3];
    const folios = journal.get(key) ?? new Set<string>();
    folios.add(ref[2]);
    journal.set(key, folios);
  }
  for (const d of docs) {
    const total = pesos(d.total_clp);
    if (d.currency !== "CLP" || d.source_type !== "FACTO"
      || !/^\d+$/.test(String(d.folio)) || !Number(d.folio)
      || !["posted", "validated"].includes(String(d.status)) || d.data_quality !== "validated"
      || String(d.issued) !== "1" || String(d.approval) !== "3" || customerTaxId(d.issuer) !== customerTaxId(issuer)
      || !/^\d{4}-\d{2}-\d{2}$/.test(String(d.issued_on)) || String(d.issued_on) > today) continue;
    if (d.document_type === "sales_credit_note" && Array.isArray(d.refs)) {
      for (const ref of d.refs) {
        if (ref?.reference_number) credits.add(String(ref.document_type_taxbureau) + ":" + ref.reference_number);
      }
      continue;
    }
    if (!saleTypes.has(String(d.document_type)) || !total || Number(d.total_clp) !== total) continue;
    if (d.document_type === "sales_invoice") invoices.set(String(d.folio), d);
    const list = byTotal.get(total) ?? [];
    list.push(d);
    byTotal.set(total, list);
  }
  const uses = new Map<string, number>();
  const ids = new Set<string>();
  const rows: StoreSale[] = [];
  for (const o of orders) {
    if (o.payment !== "paid") continue;
    const order = String(o.number);
    if (!/^\d+$/.test(order) || ids.has(order)) throw new Error("Identidad de pedido no verificable.");
    ids.add(order);
    const instant = String(o.paid);
    const paidOn = /(Z|[+-]\d\d:?\d\d)$/.test(instant) && Number.isFinite(Date.parse(instant)) ? chileDay(instant) : null;
    const amount = o.currency === "CLP" ? pesos(o.total) : null;
    const delivery = o.shipping === "delivered" ? "Entregado" : o.shipping === "shipped" ? "Enviado" : "Sin confirmar";
    const row: StoreSale = { order, paidOn, amount, delivery, reason: "invalid", references: [] };
    rows.push(row);
    if (o.status === "cancelled" || o.cancelled) {
      row.reason = "cancelled";
      continue;
    }
    if (!amount || !paidOn || paidOn > today || !["open", "closed"].includes(String(o.status))) continue;
    const valid = validCustomerTaxId(o.rut) && !["666666666", "999999999"].includes(customerTaxId(o.rut));
    // This date range is a matching heuristic, not the tax period.
    const created = Date.parse(String(o.created));
    const start = Number.isFinite(created) ? chileDay(String(o.created)) : paidOn;
    const options = (byTotal.get(amount) ?? []).filter(d => {
      const days = (Date.parse(String(d.issued_on)) - Date.parse(paidOn)) / 86400000;
      return String(d.issued_on) >= start && days <= 31;
    });
    const ledger = journal.get(order + ":" + o.gatewayId);
    for (const folio of ledger ?? []) {
      const invoice = invoices.get(folio);
      if (invoice && String(invoice.issued_on) >= start && !options.includes(invoice)) options.push(invoice);
    }
    const matches = options.filter(d => valid && customerTaxId(d.counterpart_tax_id) === customerTaxId(o.rut));
    const credited = (d: Row) => credits.has(String(d.dte) + ":" + d.folio);
    const active = matches.filter(d => !credited(d));
    const linked = active.some(d => d.document_type === "sales_invoice" && ledger?.has(String(d.folio)));
    row.reason = !valid ? "identity" : matches.some(credited) ? "credit" : active.length !== 1
      ? options.length ? "ambiguous" : "missing" : linked ? "journal" : "candidate";
    row.references = (matches.length ? matches : options).map(d => saleTypes.get(String(d.document_type)) + " " + d.folio);
    for (const ref of row.references) uses.set(ref, (uses.get(ref) ?? 0) + 1);
  }
  for (const row of rows) {
    if (["candidate", "journal"].includes(row.reason) && uses.get(row.references[0]) !== 1) row.reason = "ambiguous";
  }
  return rows.sort((a,b) => (b.paidOn ?? "").localeCompare(a.paidOn ?? "") || Number(b.order) - Number(a.order));
}
