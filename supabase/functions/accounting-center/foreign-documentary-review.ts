import { dashboardPendingInternationalEvidence } from "./dashboard-purchases.ts";

type Row = Record<string, unknown>;

export function foreignDocumentaryReviewPreview(documents: Row[], operation: Row, entityId: string, asOf: string) {
  if (!operation.id || operation.status === "cancelled" || !operation.updated_at)
    throw new Error("La importacion no esta disponible para vincular documentos.");
  if (!documents.length || documents.length > 20 || new Set(documents.map(row => row.id)).size !== documents.length)
    throw new Error("Selecciona entre 1 y 20 facturas distintas.");
  const evidence = dashboardPendingInternationalEvidence(documents, asOf);
  if (evidence.length !== documents.length || documents.some(row => row.entity_id !== entityId || !row.updated_at
    || row.foreign_trade_operation_id && row.foreign_trade_operation_id !== operation.id))
    throw new Error("Hay facturas no elegibles, duplicadas o vinculadas a otra importacion. Actualiza la lectura.");
  const rows = evidence.map(row => ({ id: row.id, folio: row.folio, issuedOn: row.issuedOn,
    counterpart: row.counterpart, netClp: row.netClp,
    updatedAt: String(documents.find(document => document.id === row.id)!.updated_at) })).sort((a,b) => a.id.localeCompare(b.id));
  return { operation: { id: String(operation.id), reference: String(operation.reference || ""),
    title: String(operation.title || ""), updatedAt: String(operation.updated_at) },
    documents: rows, netClp: rows.reduce((sum,row) => sum+row.netClp,0),
    accountingBasis: "confirmed_by_user" as const };
}

export async function foreignDocumentaryReviewKey(preview: ReturnType<typeof foreignDocumentaryReviewPreview>, reason: string) {
  const bytes = new TextEncoder().encode(JSON.stringify({ preview, reason: reason.trim() }));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),value => value.toString(16).padStart(2,"0")).join("");
}
