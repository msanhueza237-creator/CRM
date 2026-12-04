import { isTransientFinancialError } from "../../lib/financialRead.ts";

export type FinanceSnapshot<T> = { value: T; readAt: string; owner: string };
export const FINANCE_STALE_LIMIT_MS = 5 * 60 * 1000;

export function usableFinanceSnapshot<T>(snapshot: FinanceSnapshot<T> | null, owner: string, error: unknown, now = Date.now()) {
  if (!snapshot || snapshot.owner !== owner || !isTransientFinancialError(error)) return null;
  const age = now - Date.parse(snapshot.readAt);
  return age >= 0 && age < FINANCE_STALE_LIMIT_MS ? snapshot : null;
}
