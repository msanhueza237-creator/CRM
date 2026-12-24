export type ManagementCostKind = "estimate" | "price_only" | "undelivered";
export function isShippingLine(description: string) {
  return /^(?:(?:gastos?|costo|servicio) de )?(?:env[i\u00ed]o|despacho)$/i.test(description.trim().replace(/\s+/g, " "));
}
export interface ManagementCostLine {
  line: number; description: string; quantity: number; netClp: number;
  method: "current_catalog" | "margin" | "excluded_shipping"; unitCostClp: number | null;
  marginPercent: number | null; costClp: number; sku: string | null;
}
export interface ManagementCostInput {
  sourceDocumentId: string; folio: string; date: string; netClp: number;
  kind: ManagementCostKind; amountClp: number | null; evidence: string;
  lines: ManagementCostLine[]; scope: "goods" | "mixed" | "advance" | "service" | "difference" | "note";
}
export interface ManagementCostReview extends ManagementCostInput {
  id: string; revision: number; reviewedAt: string; counterpart: string;
  state: "active" | "stale" | "superseded_by_cost" | "pending_cost";
  detail: string;
}
export interface ManagementCostPreview {
  rows: ManagementCostReview[]; totalEstimatedClp: number; reviewKey: string;
}
export interface ManagementCostScenario {
  available: boolean; amountClp: number | null; documents: number;
  grossProfitClp: number | null; operatingProfitClp: number | null;
  remainingUnestimated: number; stale: number; unresolvedNotes: number;
}
