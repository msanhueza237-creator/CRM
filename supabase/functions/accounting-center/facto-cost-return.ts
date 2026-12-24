import { creditNoteCostReview, creditNoteReferences } from "./credit-note-costs.ts";
import { assertFactoPostingSaved, factoPostingPreview } from "./facto-posting-preview.ts";
import { factoHeader } from "./facto-document-policy.ts";
import { managementReadModel } from "./management-costs.ts";
import type { FactoCostReturnPreview } from "../_shared/facto-cost-return-contract.ts";

type Row = Record<string, unknown>;
const object = (value: unknown): Row => value && typeof value === "object" ? value as Row : {};
const text = (value: unknown) => String(value ?? "");

// The first controlled return for an invoice owns one database-unique key.
// Further notes require joint reconciliation, not concurrent independent refunds.
export const costReturnKey = (invoiceId: string) => `facto-cost-return:${invoiceId}`;

function quantities(document: Row) {
  const details = factoHeader(object(document.raw_payload)).details;
  if (!Array.isArray(details) || !details.length) throw new Error("Falta el detalle de productos Facto.");
  const result = new Map<string, number>();
  for (const item of details) {
    // Facto strips commas and degree signs on some credit notes. Preserve model numbers and sizes.
    const key = text(object(item).line_description).replace(/[,°]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
    const qty = Number(object(item).quantity);
    if (!key || !Number.isSafeInteger(qty) || qty < 1 || result.has(key))
      throw new Error("Hay productos ambiguos o cantidades no verificables.");
    result.set(key, qty);
  }
  return result;
}

function verifyReinvoice(input: Row, original: Row, note: Row, docs: Row[], lines: Row[], accounts: Row[]) {
  const folio = text(input.replacementFolio).trim();
  const matches = docs.filter(d => d.document_type === "sales_invoice" && text(d.folio) === folio);
  if (input.singleDeliveryConfirmed !== true || input.historicalAllocationConfirmed !== true
    || input.saleableReturnConfirmed !== false || input.notDeliveredConfirmed === true
    || !/^\d+$/.test(folio) || matches.length !== 1 || matches[0].id === original.id || original.document_type !== "sales_invoice")
    throw new Error("Indica una factura de reemplazo distinta y confirma la entrega unica y los costos historicos.");
  const replacement = matches[0];
  const documents = [original, note, replacement];
  const [sale, credit, next] = documents.map(factoPostingPreview);
  const ref = creditNoteReferences(note);
  if (!original.counterpart_tax_id || documents.some(d => d.counterpart_tax_id !== original.counterpart_tax_id
    || text(factoHeader(object(d.raw_payload)).taxbureau_validation_status) !== "3")
    || ref.length !== 1 || text(ref[0].reference_type) !== "1" || !original.external_id
    || text(ref[0].document_id) !== text(original.external_id) || next.date !== credit.date || sale.date > credit.date
    || sale.total !== credit.total || sale.tax !== credit.tax || sale.net !== credit.net
    || Number(original.exempt_amount || 0) !== Number(note.exempt_amount || 0))
    throw new Error("Se requiere anulacion total, mismo cliente y reemplazo aceptado en la fecha de la nota.");
  if (docs.some(d => d.document_type === "sales_credit_note" && d.id !== note.id && creditNoteReferences(d)
    .some(r => [original, replacement].some(inv => text(r.reference_number) === text(inv.folio)
      || (r.document_id && text(r.document_id) === text(inv.external_id))))))
    throw new Error("Hay otras notas vinculadas. Requiere conciliacion conjunta.");
  const [before, cancelled, after] = documents.map(quantities);
  if (before.size !== cancelled.size || [...before].some(([key, n]) => cancelled.get(key) !== n)
    || [...after].some(([key, n]) => n > (before.get(key) ?? 0)))
    throw new Error("Los productos y cantidades de la anulacion o del reemplazo no concuerdan.");

  const classes = new Map(accounts.map(a => [a.id, a.classification]));
  const entry = (line: Row) => object(line.accounting_journal_entries);
  const ledger = lines.filter(l => documents.some(d => d.id === entry(l).source_document_id));
  for (const preview of [sale, credit, next]) {
    const related = ledger.filter(l => entry(l).source_document_id === preview.id && entry(l).status !== "reversed");
    const sales = related.filter(l => classes.get(l.account_id) === "net_sales");
    if (sales.length !== 1 || related.some(l => entry(l).status !== "posted"))
      throw new Error("Falta un asiento de venta o anulacion vigente y unico.");
    const posting = entry(sales[0]);
    assertFactoPostingSaved(preview, posting, related.filter(l => entry(l).id === posting.id), accounts);
  }
  const costs = [sale, next].map(p => {
    const rows = ledger.filter(l => entry(l).source_document_id === p.id && ["cost_of_sales", "inventory"].includes(text(classes.get(l.account_id))));
    const cost = rows.find(l => classes.get(l.account_id) === "cost_of_sales");
    const inventory = rows.find(l => classes.get(l.account_id) === "inventory");
    const amount = Number(cost?.debit_clp);
    if (!cost || !inventory || rows.length !== 2 || entry(cost).id !== entry(inventory).id
      || entry(cost).entry_date !== p.date || !Number.isSafeInteger(amount) || amount <= 0
      || Number(inventory.credit_clp) !== amount || Number(cost.credit_clp) !== 0 || Number(inventory.debit_clp) !== 0)
      throw new Error("La factura original y su reemplazo requieren costos historicos unicos y balanceados.");
    return amount;
  });
  const sum = (items: Map<string, number>) => [...items.values()].reduce((a, b) => a + b, 0);
  const delivered = sum(after), retained = sum(before) - delivered;
  if (costs[0] !== input.amountClp || costs[1] > costs[0] || (!retained && costs[1] !== costs[0]))
    throw new Error("El costo de la anulacion o del reemplazo no corresponde al detalle conciliado.");
  return { replacement: { id: next.id, folio, costClp: costs[1], delivered, retained },
    evidence: { document: next.reviewKey, quantities: [Array.from(before), Array.from(after)],
      postings: ledger.map(l => [l.id, entry(l).id, entry(l).status, entry(l).entry_date, l.account_id, l.debit_clp, l.credit_clp]).sort() } };
}

export function previewFactoCostReturn(input: Row, documents: Row[], lines: Row[], accounts: Row[], periods: Row[], entries: Row[], today: string, managementRecords: Row[] = []): FactoCostReturnPreview {
  const note = documents.find(d => d.id === input.sourceDocumentId && d.entity_id === input.entityId);
  if (!note || note.document_type !== "sales_credit_note") throw new Error("Selecciona una nota de credito Facto de esta empresa.");
  const notePreview = factoPostingPreview(note);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(notePreview.date) || notePreview.date > today) throw new Error("La fecha de la nota no es valida o es futura.");
  const amount = Number(input.amountClp), evidence = text(input.evidence).trim();
  if (!Number.isSafeInteger(amount) || amount <= 0 || evidence.length < 20 || evidence.length > 500)
    throw new Error("Indica pesos CLP positivos y evidencia comprobada del costo y del motivo del ajuste (20 a 500 caracteres).");
  const kind = input.kind ?? "saleable_return";
  if (typeof kind !== "string" || !["saleable_return", "undelivered", "reinvoiced"].includes(kind)) throw new Error("Tipo de ajuste no admitido.");
  if (kind === "saleable_return" && input.saleableReturnConfirmed !== true)
    throw new Error("Confirma la devolucion fisica disponible para venta. Un equipo en revision no cumple esta condicion.");
  if (kind === "undelivered" && (input.notDeliveredConfirmed !== true || input.historicalAllocationConfirmed !== true || input.saleableReturnConfirmed !== false))
    throw new Error("Confirma la no entrega y la conciliacion completa del costo historico; no es una devolucion fisica.");
  const period = periods.find(p => p.entity_id === input.entityId && p.status === "open" && notePreview.date >= text(p.starts_on) && notePreview.date <= text(p.ends_on));
  if (!period) throw new Error("La fecha de la nota no corresponde a un periodo abierto.");
  const entityDocs = documents.filter(d => d.entity_id === input.entityId);
  const entityLines = lines.filter(l => object(l.accounting_journal_entries).entity_id === input.entityId);
  const entityAccounts = accounts.filter(a => a.entity_id === input.entityId);
  for (const classification of ["cost_of_sales", "inventory"]) {
    const active = entityAccounts.filter(a => a.classification === classification && a.active === true);
    if (active.length !== 1 || active[0].allows_posting !== true)
      throw new Error("Se requiere un mapeo unico y activo de costo e inventario.");
  }
  const reviews = creditNoteCostReview(entityDocs, entityLines, entityAccounts, "9999-12-31");
  const review = reviews.find(r => r.id === note.id);
  if (!review?.invoiceId || !["partial", "cancellation"].includes(review.kind) || review.originalCost === null || review.originalCost <= 0)
    throw new Error("Falta una factura de origen unica con costo historico balanceado. No se estima el costo desde la venta.");
  const invoiceId = review.invoiceId;
  const invoice = entityDocs.find(d => d.id === review.invoiceId)!;
  const invoicePreview = factoPostingPreview(invoice);
  let unitEvidence: FactoCostReturnPreview["unitEvidence"];
  if (kind === "undelivered") {
    const confirmed = managementReadModel(managementRecords.filter(r => r.entity_id === input.entityId), entityDocs, entityLines, entityAccounts)
      .find(r => r.sourceDocumentId === note.id && r.kind === "undelivered" && r.state === "pending_cost");
    if (!confirmed) throw new Error("Falta la confirmacion vigente de no entrega en Costos de gestion. No se cambia la naturaleza de la nota automaticamente.");
    const noteDetails = factoHeader(object(note.raw_payload)).details;
    const invoiceDetails = factoHeader(object(invoice.raw_payload)).details;
    if (review.kind !== "partial" || !Array.isArray(noteDetails) || noteDetails.length !== 1 || !Array.isArray(invoiceDetails))
      throw new Error("Este ajuste requiere una nota parcial de una sola linea y su factura detallada; otras notas requieren conciliacion conjunta.");
    const line = object(noteDetails[0]), description = text(line.line_description).trim();
    const matches = invoiceDetails.map(object).filter(d => text(d.line_description).trim() === description);
    const quantity = Number(line.quantity), unitCostClp = Number(input.historicalUnitCostClp);
    if (!description || matches.length !== 1 || !Number.isSafeInteger(quantity) || quantity <= 0
      || !Number.isSafeInteger(Number(matches[0].quantity)) || quantity > Number(matches[0].quantity)
      || !Number.isSafeInteger(unitCostClp) || unitCostClp <= 0 || quantity * unitCostClp !== amount)
      throw new Error("La cantidad, producto o costo unitario no concuerda con la nota y la factura original.");
    unitEvidence = { description, quantity, unitCostClp, managementReviewId: confirmed.id, revision: confirmed.revision };
  }
  const related = reviews.filter(r => r.invoiceId === review.invoiceId);
  const relatedIds = new Set([review.invoiceId, ...related.map(r => r.id)]);
  const reinvoice = kind === "reinvoiced" ? verifyReinvoice(input, invoice, note, entityDocs, entityLines, entityAccounts) : null;
  if (reinvoice) {
    if (review.kind !== "cancellation" || related.length !== 1 || entries.some(e => e.entity_id === input.entityId
      && e.idempotency_key === costReturnKey(reinvoice.replacement.id)))
      throw new Error("La refacturacion ya tiene ajustes relacionados o no es una anulacion total.");
    relatedIds.add(reinvoice.replacement.id);
  }
  const costIds = new Set(entityAccounts.filter(a => ["cost_of_sales", "inventory"].includes(text(a.classification))).map(a => a.id));
  const relatedLines = entityLines.filter(l => costIds.has(l.account_id) && relatedIds.has(text(object(l.accounting_journal_entries).source_document_id)));
  if (relatedLines.some(l => text(object(l.accounting_journal_entries).source_document_id) === review.id))
    throw new Error("La nota ya tiene costo, borrador o reversa vinculado. Revisar el existente; no se repetira.");
  if (relatedLines.some(l => object(l.accounting_journal_entries).status !== "posted"))
    throw new Error("Hay costos en borrador o reversados en la factura o sus notas; requieren conciliacion conjunta.");
  if (related.some(r => r.id !== review.id && r.reversedCost === null && relatedLines.some(l => object(l.accounting_journal_entries).source_document_id === r.id)))
    throw new Error("Hay una reversa relacionada sin evidencia balanceada; requiere conciliacion conjunta.");
  if (relatedLines.some(l => /costo estimado|margen promedio|politica porcentual/i.test(text(object(l.accounting_journal_entries).description))))
    throw new Error("El costo original esta identificado como estimado; no puede importarse como historico verificado.");
  if (entries.some(e => e.entity_id === input.entityId && (e.idempotency_key === costReturnKey(invoiceId) || e.idempotency_key === `facto-cost:${review.id}`)))
    throw new Error("Existe un registro previo de devolucion. Una segunda nota de esta factura requiere conciliacion conjunta.");
  const otherReversals = related.filter(r => r.id !== review.id).reduce((n, r) => n + (r.reversedCost || 0), 0);
  if (!Number.isFinite(otherReversals) || otherReversals < 0 || amount + otherReversals > review.originalCost)
    throw new Error("La reversa excede el costo disponible de la factura.");
  if (review.kind === "cancellation" && (notePreview.net !== invoicePreview.net || amount + otherReversals !== review.originalCost))
    throw new Error("La anulacion requiere conciliar el costo completo y las reversas previas de la factura.");
  const result = { id: review.id, folio: review.folio, date: notePreview.date, invoiceId: review.invoiceId,
    invoiceFolio: review.invoiceFolio!, originalCost: review.originalCost, otherReversals, amountClp: amount,
    ...(reinvoice ? { replacement: reinvoice.replacement } : {}),
    remainingCost: review.originalCost - otherReversals - amount, kind: kind as FactoCostReturnPreview["kind"], ...(unitEvidence ? { unitEvidence } : {}) };
  return { ...result, reviewKey: JSON.stringify({ result, evidence, note: notePreview.reviewKey, invoice: invoicePreview.reviewKey,
    reinvoice: reinvoice?.evidence,
    period: period.id, accounts: entityAccounts.filter(a => costIds.has(a.id)).map(a => [a.id, a.classification, a.active, a.allows_posting]).sort(),
    lines: relatedLines.map(l => [l.id, l.account_id, l.debit_clp, l.credit_clp, object(l.accounting_journal_entries).id, object(l.accounting_journal_entries).entry_date]).sort() }) };
}
