import { factoHeader, isPostableFactoDocument, isRejectedFactoDocument } from "./facto-document-policy.ts";
import { normalizeFactoDocument } from "./facto-document-normalization.ts";
type Row = Record<string, unknown>;
const object = (value: unknown): Row => value && typeof value === "object" ? value as Row : {};
const number = (value: unknown) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;

export function dashboardPurchaseEvidence(documents: Row[], asOf: string) {
  const seen = new Set<string>();
  return documents.flatMap(document => {
    const id = String(document.id || "");
    const issuedOn = String(document.issued_on || "");
    const type = String(document.document_type || "");
    const raw = object(document.raw_payload);
    let kind: "domestic" | "international" = "domestic";
    let netClp: number | null = null;
    let identity = id;
    // A receipt is inventory valuation, not another supplier invoice.
    if (type.startsWith("purchase_") && isPostableFactoDocument(document)) {
      const header = factoHeader(raw);
      if (type === "purchase_document") kind = "international";
      identity = `${document.source_type || "FACTO"}:${header.document_id || document.external_id || id}`;
      const rate = document.currency === "CLP" ? 1 : number(document.exchange_rate);
      if (rate && rate > 0) {
        const net = number(document.net_amount);
        const exempt = number(document.exempt_amount) || 0;
        const total = number(document.total_clp);
        const tax = number(document.tax_amount);
        netClp = net !== null && net + exempt > 0 ? (net + exempt) * rate
          : total !== null && tax !== null ? total - tax * rate : null;
      }
    }
    if (!id || seen.has(identity) || !/^\d{4}-\d{2}-\d{2}$/.test(issuedOn) || issuedOn > asOf || netClp === null || netClp < 0) return [];
    seen.add(identity);
    const creditNote = type === "purchase_credit_note";
    return [{ id, folio: String(document.folio || document.external_id || "Sin folio"), issuedOn,
      netClp: creditNote ? -netClp : netClp, kind, creditNote,
      counterpart: String(document.counterpart_name || raw.supplier_name || "Proveedor internacional"), sourceType: String(document.source_type || "FACTO") }];
  });
}

export function dashboardDocumentTotals(purchases: ReturnType<typeof dashboardPurchaseEvidence>, sales: Array<{ netClp: number; creditNote: boolean }>) {
  const purchasesDomestic = purchases.filter(row => row.kind === "domestic").reduce((sum, row) => sum + row.netClp, 0);
  const purchasesInternational = purchases.filter(row => row.kind === "international").reduce((sum, row) => sum + row.netClp, 0);
  return { purchasesDomestic, purchasesInternational, purchasesNet: purchasesDomestic + purchasesInternational,
    purchaseCreditNotes: -purchases.filter(row => row.creditNote).reduce((sum, row) => sum + row.netClp, 0) || 0,
    salesCreditNotes: -sales.filter(row => row.creditNote).reduce((sum, row) => sum + row.netClp, 0) || 0 };
}

// Pending evidence is informational only: never pass it to approved purchase totals.
export function dashboardPendingInternationalEvidence(documents: Row[], asOf: string) {
  const keys = (document: Row) => [
    JSON.stringify([document.entity_id, "FACTO", factoHeader(object(document.raw_payload)).document_id || document.external_id || document.id]),
    JSON.stringify([document.entity_id, "purchase_document", String(document.counterpart_tax_id || "").trim().toUpperCase(), document.folio, document.issued_on]),
  ];
  const seen = new Set(documents.filter(isPostableFactoDocument).flatMap(keys));
  const candidates = documents.flatMap(document => {
    if (document.source_type !== "FACTO" || document.document_type !== "purchase_document"
      || document.status !== "pending" || document.data_quality !== "pending" || isRejectedFactoDocument(document)) return [];
    const raw = object(document.raw_payload), header = factoHeader(raw);
    const issuedOn = String(document.issued_on || "");
    if (!document.id || !/^\d{4}-\d{2}-\d{2}$/.test(issuedOn) || !Number.isFinite(Date.parse(issuedOn))
      || new Date(issuedOn).toISOString().slice(0, 10) !== issuedOn || issuedOn > asOf
      || String(header.document_type_id) !== "57" || String(header.received_issued_flag) !== "0"
      || String(header.document_status) !== "1" || !header.document_id
      || String(header.document_id) !== String(document.external_id)) return [];
    const normalized = normalizeFactoDocument(raw, true, String(document.external_id));
    if (normalized.errors.length || !normalized.taxId.trim() || normalized.issuedOn !== issuedOn
      || normalized.folio !== String(document.folio) || normalized.taxId.trim().toUpperCase() !== String(document.counterpart_tax_id || "").trim().toUpperCase()
      || normalized.currency !== document.currency || normalized.exchangeRate <= 0
      || [normalized.net, normalized.exempt, normalized.tax].some(value => value < 0) || normalized.totalClp <= 0
      || [[document.net_amount, normalized.net], [document.exempt_amount, normalized.exempt], [document.tax_amount, normalized.tax],
        [document.total_amount, normalized.total], [document.total_clp, normalized.totalClp], [document.exchange_rate, normalized.exchangeRate]]
        .some(([stored, expected]) => number(stored) === null || Math.abs(Number(stored) - Number(expected)) > 0.01)) return [];
    return [{ keys: keys(document), id: String(document.id), folio: normalized.folio, issuedOn,
      netClp: (normalized.net + normalized.exempt) * normalized.exchangeRate, kind: "international" as const,
      counterpart: normalized.counterpart, sourceType: "FACTO" }];
  });
  return candidates.flatMap(candidate => {
    if (candidate.keys.some(key => seen.has(key)) || candidates.some(other => other !== candidate
      && other.keys.some(key => candidate.keys.includes(key)) && Math.abs(other.netClp - candidate.netClp) > 0.01)) return [];
    candidate.keys.forEach(key => seen.add(key));
    return [{ id: candidate.id, folio: candidate.folio, issuedOn: candidate.issuedOn, netClp: candidate.netClp,
      kind: candidate.kind, counterpart: candidate.counterpart, sourceType: candidate.sourceType }];
  });
}

export function dashboardPendingPurchaseTotals(purchases: ReturnType<typeof dashboardPendingInternationalEvidence>) {
  return { purchasesInternationalPending: purchases.reduce((sum, row) => sum + row.netClp, 0), purchasesInternationalPendingDocuments: purchases.length };
}
