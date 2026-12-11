export type MercadoPagoConnection = {
  status: "not_configured" | "verified";
  checkedAt: string;
  mode: "read_only";
  account: { id: string; siteId: "MLC" } | null;
  reports: { configurationReadVerified: true; includesWithdrawals: boolean | null } | null;
};
