import { factoHeader, factoIdentity } from "./facto-document-policy.ts";
import { normalizeFactoDocument } from "./facto-document-normalization.ts";

type Row = Record<string, unknown>;
const object = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const identity = (value: unknown) => String(value || "").replace(/[^a-z0-9]/gi, "").toUpperCase();

// A matching balance is not approval of an inconsistent tax breakdown. Require
// both official API representations, bound to this entity, before using it.
export function reportedPurchaseSources(records: Row[], entityTaxId: string, now = Date.now()): Row[] {
  const groups = new Map<string, Row[]>();
  for (const record of records) {
    const payload = object(record.payload), header = factoHeader(payload);
    const resource = String(record.resource);
    const { purchase, externalId } = factoIdentity(payload, resource, String(record.external_id || ""));
    if (!purchase || !/^[0-9]+$/.test(externalId) || String(record.external_id) !== externalId
      || !["purchase_documents", "purchase_document_details"].includes(resource)) continue;
    const key = `facto:purchase:${externalId}`;
    groups.set(key, [...(groups.get(key) || []), { ...record, header, externalId }]);
  }
  const sources: Row[] = [];
  for (const [sourceKey, group] of groups) {
    if (group.length !== 2 || new Set(group.map(record => record.resource)).size !== 2) continue;
    const normalized = group.map(record => {
      const header = object(record.header);
      const age = now - Date.parse(String(record.observed_at));
      if (!entityTaxId || identity(header.receiver_tax_id_code) !== identity(entityTaxId)
        || String(header.received_issued_flag) !== "0" || String(header.document_status) !== "1"
        || String(header.taxbureau_validation_status) === "5" || String(header.currency_id) !== "39"
        || !Number.isFinite(age) || age < -60_000 || age > 24 * 60 * 60 * 1000) return null;
      const value = normalizeFactoDocument(object(record.payload), true, String(record.externalId));
      if (value.documentType !== "purchase_invoice" || value.currency !== "CLP" || value.exchangeRate !== 1
        || !value.issuedOn || !identity(value.taxId) || value.total <= 0
        || value.errors.length !== 1 || value.errors[0] !== "totals_mismatch") return null;
      return value;
    });
    if (!normalized[0] || !normalized[1]) continue;
    const left = normalized[0], right = normalized[1];
    if (["documentType", "folio", "issuedOn", "currency", "exchangeRate", "net", "tax", "exempt", "total", "totalClp"]
      .some(key => left[key as keyof typeof left] !== right[key as keyof typeof right])
      || identity(left.taxId) !== identity(right.taxId)) continue;
    const record = group.find(row => row.resource === "purchase_document_details")!;
    sources.push({
      id: sourceKey, source_key: sourceKey, source_type: "FACTO", source_id: record.id,
      external_id: record.externalId, document_type: left.documentType, folio: left.folio,
      counterpart_tax_id: left.taxId, counterpart_name: left.counterpart, issued_on: left.issuedOn,
      due_on: left.dueOn, currency: left.currency, exchange_rate: left.exchangeRate,
      net_amount: left.net, exempt_amount: left.exempt, tax_amount: left.tax,
      total_amount: left.total, total_clp: left.totalClp, status: "inconsistent", data_quality: "inconsistent",
      raw_payload: { ...object(record.payload), reported_balance_review: "totals_mismatch" },
      observed_at: record.observed_at, source_updated_at: record.updated_at,
    });
  }
  return sources;
}
