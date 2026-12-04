import type { FactoExcelPreview } from "./facto-excel-parsers.ts";

type Row = Record<string, unknown>;
export const verifiedUnpaidFormat = "facto_verified_unpaid_documents_v1";

const identity = (value: unknown) => String(value || "").replace(/[^a-z0-9]/gi, "").toUpperCase();
const amount = (value: unknown) => value === null || value === undefined || value === "" ? NaN : Number(value);
const sameAmount = (left: unknown, right: unknown) => Number.isFinite(amount(left))
  && Number.isFinite(amount(right)) && Math.abs(amount(left) - amount(right)) < 0.011;

// The general export does not prove its scope or currency. Only existing, validated
// source documents can establish the amounts and currency of every exported row.
export function verifyGenericUnpaidSources(preview: FactoExcelPreview, sources: Row[]): FactoExcelPreview {
  if (preview.profile !== "facto_unpaid_documents" || preview.source_type !== "COLLECTIONS"
    || !preview.rows.length || preview.rows.some(row => row.errors.length || row.data.source_format !== "facto_generic_documents_v1")) {
    throw new Error("El reporte general debe estar completo, sin errores ni formatos mezclados.");
  }
  const represented = new Set<string>();
  const rows = preview.rows.map(row => {
    const data = row.data;
    const taxId = identity(data.counterpart_tax_id);
    const candidates = sources.filter(source => source.source_type === "FACTO"
      && String(source.folio) === String(data.document_number)
      && source.document_type === data.document_type && source.issued_on === data.issued_on
      && taxId && identity(source.counterpart_tax_id) === taxId);
    const source = candidates[0];
    const fail = (reason: string): never => { throw new Error(`Documento ${data.document_number}: ${reason}. No se aplicaron saldos.`); };
    if (candidates.length !== 1 || !source?.id) fail("no hay una coincidencia unica por tipo, folio, fecha y contraparte");
    if (represented.has(String(source.id))) fail("el documento esta repetido");
    represented.add(String(source.id));
    if (!["validated", "posted"].includes(String(source.status)) || source.data_quality !== "validated") fail("el original requiere revision");
    if (source.currency !== "CLP" || amount(source.exchange_rate) !== 1) fail("moneda o tipo de cambio sin acreditar en CLP");
    if (!sameAmount(amount(source.net_amount) + amount(source.exempt_amount), data.net_clp)
      || !sameAmount(source.tax_amount, data.taxes_total_clp)
      || !sameAmount(source.total_amount, data.total_clp) || !sameAmount(source.total_clp, data.total_clp)) fail("importes distintos del documento original");
    if (!(amount(data.reported_balance_clp) > 0) || !(amount(data.reported_paid_clp) >= 0)
      || !sameAmount(amount(data.reported_paid_clp) + amount(data.reported_balance_clp), data.total_clp)) fail("saldo impago o abono inconsistente");
    const expectedKind = String(source.document_type).endsWith("_credit_note") ? "adjustment"
      : String(source.document_type).endsWith("_dispatch_guide") ? "informational"
      : String(source.document_type).startsWith("sales_") && data.direction === "sale" ? "receivable"
      : String(source.document_type).startsWith("purchase_") && data.direction === "purchase" ? "payable" : null;
    if (!expectedKind || data.balance_kind !== expectedKind) fail("tipo de documento no compatible con cartera");
    return { ...row, data: { ...data, source_format: verifiedUnpaidFormat, verified_source_document_id: source.id } };
  });
  return { ...preview, rows,
    warnings: preview.warnings.filter(warning => !warning.startsWith("Listado general de documentos:")),
    summary: { ...preview.summary, source_format: verifiedUnpaidFormat, preview_only: false,
      source_verified_documents: rows.length, allow_absent_closure: true },
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export function assertUnpaidRowsMatch(preview: FactoExcelPreview, stored: Row[], allowPreviewUpgrade = false) {
  if (preview.rows.length !== stored.length) throw new Error("La previsualizacion no contiene todas las filas del original.");
  for (const row of preview.rows) {
    const matches = stored.filter(saved => Number(saved.row_number) === row.row_number && saved.fingerprint === row.fingerprint);
    if (matches.length !== 1) throw new Error("La identidad de las filas difiere del Excel original.");
    const saved = matches[0];
    if (!Array.isArray(saved.validation_errors) || saved.validation_errors.length) throw new Error("La previsualizacion tiene errores pendientes.");
    const data = { ...(saved.normalized_data as Row) };
    delete data.kind;
    if (allowPreviewUpgrade && data.source_format === "facto_generic_documents_v1") {
      data.source_format = verifiedUnpaidFormat;
      data.verified_source_document_id = row.data.verified_source_document_id;
    }
    if (stableJson(data) !== stableJson(row.data)) throw new Error("Los datos guardados difieren del original o de sus documentos. Vuelve a revisar el reporte.");
  }
}
