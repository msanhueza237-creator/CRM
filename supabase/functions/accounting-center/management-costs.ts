import { factoHeader, isPostableFactoDocument, isRejectedFactoDocument } from "./facto-document-policy.ts";
import { creditNoteCostReview, type CreditNoteCostReview } from "./credit-note-costs.ts";
import { isShippingLine } from "../_shared/management-cost-contract.ts";
import type { ManagementCostInput, ManagementCostReview, ManagementCostScenario } from "../_shared/management-cost-contract.ts";

type Row = Record<string, unknown>;
const object = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: unknown) => String(v ?? "");
export function canonicalReview(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalReview).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalReview((value as Row)[k])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}
const snapshotKeys = ["id", "entity_id", "source_type", "document_type", "external_id", "folio", "counterpart_tax_id", "issued_on", "currency", "exchange_rate", "net_amount", "exempt_amount", "tax_amount", "total_amount", "total_clp", "status", "data_quality"];
export function managementSourceSnapshot(source: Row) {
  const header = factoHeader(object(source.raw_payload));
  return { ...Object.fromEntries(snapshotKeys.map(k => [k, source[k] ?? null])),
    details: header.details ?? [], references: header.references ?? [], sii: text(header.taxbureau_validation_status), direction: text(header.received_issued_flag) };
}
export function latestManagementReviews(records: Row[]) {
  const latest = new Map<string, Row>();
  for (const record of records) if (Number(record.revision) > Number(latest.get(text(record.source_document_id))?.revision || 0)) latest.set(text(record.source_document_id), record);
  return [...latest.values()];
}
export function sourceHasCostMovement(sourceId: string, lines: Row[], accounts: Row[]) {
  const costAccounts = new Set(accounts.filter(a => ["cost_of_sales", "inventory"].includes(text(a.classification))).map(a => a.id));
  return lines.some(l => object(l.accounting_journal_entries).source_document_id === sourceId && costAccounts.has(l.account_id));
}
export function managementDraft(source: Row): ManagementCostInput {
  const header = factoHeader(object(source.raw_payload));
  const details = Array.isArray(header.details) ? header.details.map(object) : [];
  const net = Number(source.net_amount) + Number(source.exempt_amount);
  const nominal = details.map(d => Number(d.quantity) * Number(d.unit_price));
  const total = nominal.reduce((a, b) => a + b, 0);
  const note = source.document_type === "sales_credit_note";
  if (!Number.isSafeInteger(net) || net <= 0 || (!note && (!details.length || !Number.isFinite(total) || total <= 0)))
    throw new Error("El documento no tiene un neto o detalle valido para preparar la revision.");
  let allocated = 0;
  const lines = note ? [] : details.map((d, i) => {
    const lineNet = i === details.length - 1 ? net - allocated : Math.round(net * nominal[i] / total); allocated += lineNet;
    return { line: i + 1, description: text(d.line_description), quantity: Number(d.quantity), netClp: lineNet,
      method: "margin" as const, marginPercent: 30, unitCostClp: null, costClp: Math.round(lineNet * .7), sku: null };
  });
  return { sourceDocumentId: text(source.id), folio: text(source.folio), date: text(source.issued_on), netClp: net,
    kind: note ? "price_only" : "estimate", amountClp: note ? null : lines.reduce((s, l) => s + l.costClp, 0),
    evidence: "", lines, scope: note ? "note" : "mixed" };
}
export function validateManagementInput(value: unknown, source: Row, noteReview?: CreditNoteCostReview): ManagementCostInput {
  const v = object(value), header = factoHeader(object(source.raw_payload));
  const net = Number(source.net_amount) + Number(source.exempt_amount);
  if (source.source_type !== "FACTO" || !isPostableFactoDocument(source) || isRejectedFactoDocument(source)
    || source.currency !== "CLP" || Number(source.exchange_rate) !== 1 || !Number.isSafeInteger(net) || net <= 0
    || v.sourceDocumentId !== source.id || v.folio !== source.folio || v.date !== source.issued_on || v.netClp !== net)
    throw new Error("La identidad, fecha, moneda o neto no coincide con un documento Facto vigente.");
  const evidence = text(v.evidence).trim();
  if (evidence.length < 30 || evidence.length > 2000) throw new Error("Registra evidencia de 30 a 2000 caracteres.");
  const base = { sourceDocumentId: text(source.id), folio: text(source.folio), date: text(source.issued_on), netClp: net, evidence };
  if (v.kind === "price_only" || v.kind === "undelivered") {
    if (source.document_type !== "sales_credit_note" || noteReview?.kind !== "partial" || !noteReview.invoiceId
      || noteReview.reversedCost !== null || v.amountClp !== null || v.scope !== "note" || !Array.isArray(v.lines) || v.lines.length)
      throw new Error("La revision requiere una nota parcial sin reversa, con factura unica. No admite importe ni movimientos.");
    return { ...base, kind: v.kind, scope: "note", amountClp: null, lines: [] };
  }
  if (v.kind !== "estimate" || !["sales_invoice", "sales_exempt_invoice", "sales_receipt", "sales_exempt_receipt"].includes(text(source.document_type)))
    throw new Error("Solo se estiman ventas vigentes, nunca notas de credito.");
  if (!["goods", "mixed", "advance", "service", "difference"].includes(text(v.scope))) throw new Error("Indica la naturaleza de la estimacion.");
  const details = Array.isArray(header.details) ? header.details.map(object) : [];
  const proposed = Array.isArray(v.lines) ? v.lines.map(object) : [];
  if (!details.length || details.length > 100 || proposed.length !== details.length) throw new Error("La propuesta debe incluir todas las lineas del documento.");
  const nominal = details.map(d => Number(d.quantity) * Number(d.unit_price));
  const nominalTotal = nominal.reduce((sum, n) => sum + n, 0);
  if (nominal.some(n => !Number.isFinite(n) || n < 0) || nominalTotal <= 0) throw new Error("No se puede distribuir el neto entre las lineas originales.");
  let allocated = 0;
  const lines = details.map((d, i): ManagementCostInput["lines"][number] => {
    const p = proposed[i], quantity = Number(d.quantity);
    const netClp = i === details.length - 1 ? net - allocated : Math.round(net * nominal[i] / nominalTotal);
    allocated += netClp;
    if (p.line !== i + 1 || p.description !== d.line_description || p.quantity !== quantity || p.netClp !== netClp || quantity <= 0 || netClp < 0)
      throw new Error("Una linea difiere de la cantidad, descripcion o neto sin IVA original.");
    let costClp: number;
    if (p.method === "excluded_shipping") {
      if (v.scope !== "mixed" || !isShippingLine(text(d.line_description))
        || p.sku !== null || p.unitCostClp !== null || p.marginPercent !== null)
        throw new Error("Solo se puede excluir el despacho identificado en un documento mixto.");
      // Zero contribution to this goods estimate, not an assertion about freight cost.
      costClp = 0;
    } else if (p.method === "current_catalog") {
      if (typeof p.unitCostClp !== "number" || !Number.isFinite(p.unitCostClp) || p.unitCostClp <= 0 || !text(p.sku).trim() || text(p.sku).length > 100
        || isShippingLine(text(d.line_description)) || /env[ií]o|adelanto|anticipo|diferencia/i.test(text(d.line_description)) || p.marginPercent !== null)
        throw new Error("El costo actual requiere SKU, costo positivo y evidencia CLP; no se aplica a anticipos o servicios.");
      costClp = Math.round(quantity * p.unitCostClp);
    } else if (p.method === "margin") {
      if (typeof p.marginPercent !== "number" || !Number.isFinite(p.marginPercent) || p.marginPercent < 0 || p.marginPercent >= 100 || p.unitCostClp !== null || p.sku !== null)
        throw new Error("Indica un margen de gestion valido, no un costo historico.");
      costClp = Math.round(netClp * (1 - p.marginPercent / 100));
    } else throw new Error("Metodo de estimacion desconocido.");
    if (!Number.isSafeInteger(costClp) || costClp < 0 || p.costClp !== costClp) throw new Error("El costo de linea no coincide con su metodo de calculo.");
    return { line: i + 1, description: text(d.line_description), quantity, netClp, method: p.method,
      unitCostClp: p.unitCostClp as number | null, marginPercent: p.marginPercent as number | null, costClp, sku: p.sku as string | null };
  });
  if (lines.some(l => l.method === "excluded_shipping") && !lines.some(l => l.method === "current_catalog" && l.costClp > 0))
    throw new Error("Para excluir el despacho se requiere mercaderia con costo de catalogo verificado.");
  const amountClp = lines.reduce((sum, l) => sum + l.costClp, 0);
  if (amountClp <= 0 || !Number.isSafeInteger(amountClp) || v.amountClp !== amountClp) throw new Error("El total estimado no coincide con sus lineas.");
  return { ...base, kind: "estimate", scope: v.scope as ManagementCostInput["scope"], amountClp, lines };
}

export function managementReadModel(records: Row[], documents: Row[], lines: Row[], accounts: Row[]): ManagementCostReview[] {
  const sources = new Map(documents.map(d => [text(d.id), d]));
  const linkedNotes = new Set(creditNoteCostReview(documents, lines, accounts, "9999-12-31").map(n => n.invoiceId).filter(Boolean));
  return latestManagementReviews(records).map(record => {
    const payload = object(record.payload) as unknown as ManagementCostInput, source = sources.get(text(record.source_document_id));
    const related = record.related_source_id ? sources.get(text(record.related_source_id)) : null;
    const costExists = sourceHasCostMovement(text(record.source_document_id), lines, accounts);
    const currentSnapshot = source ? managementSourceSnapshot(source) : null;
    const savedSnapshot = object(record.source_snapshot);
    // Posting changes the lifecycle status, not the reviewed document's economic facts.
    const postedCostExists = sourceHasCostMovement(text(record.source_document_id),
      lines.filter(line => object(line.accounting_journal_entries).status === "posted"), accounts);
    const sourceMatches = currentSnapshot && (canonicalReview(currentSnapshot) === canonicalReview(savedSnapshot)
      || postedCostExists && savedSnapshot.status === "validated" && source?.status === "posted"
        && canonicalReview({ ...currentSnapshot, status: "validated" }) === canonicalReview(savedSnapshot));
    const matches = source && !(payload.kind === "estimate" && linkedNotes.has(text(record.source_document_id)))
      && sourceMatches
      && (!record.related_source_id || related && canonicalReview(managementSourceSnapshot(related)) === canonicalReview(record.related_snapshot));
    const state = !matches ? "stale" : costExists ? "superseded_by_cost" : payload.kind === "undelivered" ? "pending_cost" : "active";
    const detail = state === "stale" ? "El documento cambio; revisar nuevamente. No incluido en el escenario."
      : state === "superseded_by_cost" ? "Hay movimientos contables de costo; no se suma la estimacion."
      : payload.kind === "price_only" ? "Correccion de monto confirmada, sin retorno fisico ni reversa de costo."
      : payload.kind === "undelivered" ? "Unidad no entregada; costo original por verificar. Sin nueva entrada de stock ni registro de reembolso."
      : "Estimacion de gestion, no costo historico ni asiento contable.";
    return { ...payload, id: text(record.id), revision: Number(record.revision), reviewedAt: text(record.created_at), counterpart: text(source?.counterpart_name), state, detail };
  });
}
export function applyManagementNoteReviews(reviews: CreditNoteCostReview[], management: ManagementCostReview[]) {
  for (const review of reviews) {
    const item = management.find(r => r.sourceDocumentId === review.id);
    if (review.kind !== "partial" || !review.invoiceId || review.reversedCost !== null) continue;
    if (item?.kind === "price_only" && item.state === "active") { review.pending = false; review.detail = item.detail; }
    if (item?.kind === "undelivered" && item.state === "pending_cost") { review.pending = true; review.detail = item.detail; }
  }
}
export function managementScenario(rows: ManagementCostReview[], from: string, to: string,
  totals: { grossProfit: number; operatingProfit: number; salesCostMissingDocuments?: number; creditNoteCostPending?: number }, available = true): ManagementCostScenario {
  const period = rows.filter(r => r.date >= from && r.date <= to);
  const estimates = period.filter(r => r.kind === "estimate" && r.state === "active");
  const amount = estimates.reduce((sum, r) => sum + (r.amountClp ?? 0), 0);
  return { available, amountClp: available ? amount : null, documents: estimates.length,
    grossProfitClp: available ? totals.grossProfit - amount : null, operatingProfitClp: available ? totals.operatingProfit - amount : null,
    remainingUnestimated: Math.max(0, (totals.salesCostMissingDocuments || 0) - estimates.length),
    stale: period.filter(r => r.state === "stale").length, unresolvedNotes: totals.creditNoteCostPending || 0 };
}
