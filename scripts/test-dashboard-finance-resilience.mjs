import assert from "node:assert/strict";
import { test } from "node:test";
import { FinancialReadError, readFinancialSnapshot } from "../src/lib/financialRead.ts";
import { FINANCE_STALE_LIMIT_MS, usableFinanceSnapshot } from "../src/modules/dashboard/financeSnapshot.ts";

test("summary retries one transient failure and returns the new read", async () => {
  let calls = 0;
  const result = await readFinancialSnapshot(async () => {
    if (++calls === 1) throw new FinancialReadError("temporary", 503);
    return { total: 123 };
  });
  assert.equal(calls, 2);
  assert.deepEqual(result, { total: 123 });
});

test("persistent resource limit gets only one retry", async () => {
  let calls = 0;
  await assert.rejects(readFinancialSnapshot(async () => {
    calls++;
    throw new FinancialReadError("resource limit", 546);
  }));
  assert.equal(calls, 2);
});

test("authorization, validation and unknown errors are not retried", async () => {
  for (const status of [400, 401, 403, 409, 500]) {
    let calls = 0;
    await assert.rejects(readFinancialSnapshot(async () => { calls++; throw new FinancialReadError("denied", status); }));
    assert.equal(calls, 1);
  }
});

test("unmount aborts a hung read and never retries", async () => {
  const controller = new AbortController();
  let calls = 0;
  const promise = readFinancialSnapshot(async () => { calls++; return new Promise(() => {}); }, controller.signal);
  controller.abort();
  await assert.rejects(promise, { name: "AbortError" });
  assert.equal(calls, 1);
});

test("snapshot preserves amounts and timestamp only for a recent same-user transient failure", () => {
  const now = Date.parse("2026-12-04T15:00:00Z");
  const snapshot = { owner: "user:finanzas", readAt: new Date(now - 60000).toISOString(), value: { receivables: 123, suppressed: true } };
  const failure = new FinancialReadError("temporary", 503);
  assert.equal(usableFinanceSnapshot(snapshot, snapshot.owner, failure, now), snapshot);
  assert.equal(usableFinanceSnapshot(null, snapshot.owner, failure, now), null);
  assert.equal(usableFinanceSnapshot(snapshot, "other:finanzas", failure, now), null);
  assert.equal(usableFinanceSnapshot(snapshot, "user:vendedor", failure, now), null);
  assert.equal(usableFinanceSnapshot(snapshot, snapshot.owner, failure, now + FINANCE_STALE_LIMIT_MS), null);
  assert.equal(usableFinanceSnapshot(snapshot, snapshot.owner, failure, now - 120000), null);
  for (const status of [401, 403, 409, 500]) assert.equal(usableFinanceSnapshot(snapshot, snapshot.owner, new FinancialReadError("denied", status), now), null);
});
