export type MercadoPagoConnection = {
  status: "not_configured" | "verified";
  checkedAt: string;
  mode: "read_only";
  account: { id: string; siteId: "MLC" } | null;
  reports: { configurationReadVerified: true; includesWithdrawals: boolean | null } | null;
};

export type MercadoPagoReleaseReport = {
  id: string; userId: string; accountId: string; fileName: string;
  beginDate: string; endDate: string; status: string; currency: "CLP";
};
export type MercadoPagoReleaseRow = {
  rowNumber: number; date: string; instant: string; sourceId: string; description: string;
  credit: number; debit: number; amount: number; balance: number; eventKey: string;
  kind: "movement" | "withdrawal" | "reserve";
  comparison: "new" | "duplicate" | "review";
};
export type MercadoPagoReleaseReview = {
  report: MercadoPagoReleaseReport; checkedAt: string; hash: string; evidencePath: string;
  opening: number; closing: number; credits: number; debits: number; difference: number;
  controlRows: number; rows: MercadoPagoReleaseRow[];
  groups: Array<{ description: string; count: number; credits: number; debits: number }>;
  errors: string[]; warnings: string[]; balanced: boolean;
  comparison: { new: number; duplicate: number; review: number; existing: number };
  previewOnly: true;
  importPlan?: MercadoPagoImportPlan;
};

export type MercadoPagoImportDecision = "new" | "registered" | "reserve" | "historical" | "review" | "period" | "unsupported";
export type MercadoPagoImportPlan = {
  key: string; bankAccountId: string; legacyThrough: string | null;
  items: Array<{ eventKey: string; fingerprint: string; rowNumber: number; decision: MercadoPagoImportDecision }>;
  counts: Record<MercadoPagoImportDecision, number>;
  credits: number; debits: number; errors: string[];
};
export type MercadoPagoImportResult = {
  batchId: string; imported: number; alreadyRegistered: number; excluded: number;
  credits: number; debits: number; journalEntriesCreated: 0; reconciled: 0;
  balancesChanged: false; status: "movements_registered";
};
