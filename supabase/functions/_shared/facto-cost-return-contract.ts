export type FactoCostReturnInput = {
  entityId: string;
  sourceDocumentId: string;
  amountClp: number;
  evidence: string;
  saleableReturnConfirmed: boolean;
  kind?: "saleable_return" | "undelivered";
  notDeliveredConfirmed?: boolean;
  historicalUnitCostClp?: number;
  historicalAllocationConfirmed?: boolean;
};

export type FactoCostReturnPreview = {
  id: string;
  folio: string;
  date: string;
  invoiceId: string;
  invoiceFolio: string;
  originalCost: number;
  otherReversals: number;
  amountClp: number;
  remainingCost: number;
  kind: "saleable_return" | "undelivered";
  unitEvidence?: { description: string; quantity: number; unitCostClp: number; managementReviewId: string; revision: number };
  reviewKey: string;
};
