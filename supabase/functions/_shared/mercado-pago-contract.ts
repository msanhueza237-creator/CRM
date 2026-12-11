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
};
