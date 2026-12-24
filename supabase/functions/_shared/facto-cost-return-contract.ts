export type FactoCostReturnInput = {
  entityId: string;
  sourceDocumentId: string;
  amountClp: number;
  evidence: string;
  saleableReturnConfirmed: boolean;
  kind?: "saleable_return" | "undelivered" | "reinvoiced";
  replacementFolio?: string;
  singleDeliveryConfirmed?: boolean;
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
  kind: NonNullable<FactoCostReturnInput["kind"]>;
  replacement?: { id: string; folio: string; costClp: number; delivered: number; retained: number };
  unitEvidence?: { description: string; quantity: number; unitCostClp: number; managementReviewId: string; revision: number };
  reviewKey: string;
};
