import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { registerHooks, createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { analyzeReleaseRecords, compareReleaseHistory, chileDay, RELEASE_COLUMNS } from "../supabase/functions/accounting-center/mercado-pago-release.ts";
import { releaseReportSession } from "../supabase/functions/accounting-center/mercado-pago-reports.ts";
const require = createRequire(import.meta.url);
registerHooks({ resolve(specifier, context, next) {
  return specifier === "npm:xlsx@0.18.5" ? { url: pathToFileURL(require.resolve("xlsx")).href, shortCircuit: true } : next(specifier, context);
} });
const { readReleaseFile } = await import("../supabase/functions/accounting-center/mercado-pago-release-file.ts");

const report = { id: "123", userId: "456", accountId: "789", fileName: "reserve-example.csv", beginDate: "2026-12-01T03:00:00Z", endDate: "2026-12-02T02:59:59Z", status: "enabled", currency: "CLP" };
const record = (type, description, credit, debit, balance, time = "2026-12-01T10:00:00-04:00") => ({ RECORD_TYPE: type, DESCRIPTION: description, DATE: time, SOURCE_ID: type === "release" ? "event123" : "", CURRENCY: type === "release" ? "CLP" : "", NET_CREDIT_AMOUNT: String(credit), NET_DEBIT_AMOUNT: String(debit), BALANCE_AMOUNT: String(balance), METADATA: "" });
function fixture() { return [
  record("initial_available_balance", "", 1000, 0, 1000, "2026-11-30T23:00:00-04:00"),
  record("release", "reserve_for_payout", 0, 100, 900),
  record("available_balance", "pre_payout_event123", 1000, 0, 900),
  record("release", "reserve_for_payout", 100, 0, 1000),
  record("release", "payout", 0, 100, 900),
  record("available_balance", "post_payout_event123", 900, 0, 900),
  record("total", "", 900, 0, 0, ""),
]; }
test("withdrawals, temporary reserves and controls are distinct, opening + events equals closing", async () => {
  const result = await analyzeReleaseRecords(fixture(), report);
  assert.equal(result.balanced, true); assert.equal(result.rows.length, 3); assert.equal(result.controlRows, 4);
  assert.equal(result.credits, 100); assert.equal(result.debits, 200); assert.equal(result.closing, 900);
  assert.equal(result.rows[2].kind, "withdrawal"); assert.equal(result.rows[0].kind, "reserve");
  assert.equal(new Set(result.rows.map(row => row.eventKey)).size, 3);
  assert.equal(result.previewOnly, true);
});
for (const [name, mutate] of [
  ["missing opening", rows => rows.shift()], ["missing final total", rows => rows.pop()],
  ["unknown record", rows => rows[1].RECORD_TYPE = "unknown"],
  ["missing currency", rows => rows[1].CURRENCY = ""], ["foreign currency", rows => rows[1].CURRENCY = "USD"],
  ["unknown debit", rows => rows[1].NET_DEBIT_AMOUNT = "unknown"], ["negative credit", rows => rows[1].NET_CREDIT_AMOUNT = "-100"],
  ["both debit and credit", rows => rows[1].NET_CREDIT_AMOUNT = "100"], ["missing identity", rows => rows[1].SOURCE_ID = ""],
  ["unknown date zone", rows => rows[1].DATE = "2026-12-01T10:00:00"],
  ["outside coverage", rows => rows[1].DATE = "2026-11-30T10:00:00Z"], ["unbalanced", rows => rows.at(-1).NET_CREDIT_AMOUNT = "901"],
  ["broken running balance", rows => rows[1].BALANCE_AMOUNT = "99"],
  ["repeated event", rows => rows.splice(2, 0, { ...rows[1] })],
]) test(`rejects ${name}`, async () => { const rows = fixture(); mutate(rows); assert.equal((await analyzeReleaseRecords(rows, report)).balanced, false); });
test("Chilean day respects daylight saving and does not slice provider date text", () => {
  assert.equal(chileDay("2026-11-30T23:00:00-04:00"), "2026-12-01");
  assert.equal(chileDay("2026-05-01T03:00:00Z"), "2026-04-30");
});
test("actual CSV parser preserves identifiers, quoted metadata and mandatory headers", async () => {
  const XLSX = require("xlsx");
  const rows = fixture(); rows[1].METADATA = '{"reference":"part;one"}';
  const sheet = XLSX.utils.json_to_sheet(rows);
  const csv = XLSX.utils.sheet_to_csv(sheet, { FS: ";" });
  const result = await readReleaseFile(new TextEncoder().encode(csv), report);
  assert.equal(result.balanced, true); assert.equal(result.rows.length, 3);
  await assert.rejects(readReleaseFile(new TextEncoder().encode(csv.replace("CURRENCY", "WRONG_CURRENCY")), report));
  await assert.rejects(readReleaseFile(new TextEncoder().encode("<html>invalid</html>"), report));
});
test("old transaction IDs and amounts only suggest duplicates, never silently discard", async () => {
  const { rows } = await analyzeReleaseRecords(fixture(), report);
  const existing = [{ id: "old", transaction_date: rows[0].date, amount: -100, currency: "CLP", operation_number: "event123", metadata: {}, reconciliation_status: "matched" }];
  const before = JSON.stringify(existing);
  assert.deepEqual(compareReleaseHistory(rows, existing), { new: 0, duplicate: 0, review: 3, existing: 1 });
  assert.equal(JSON.stringify(existing), before);
  existing[0].metadata.mercado_pago_event_key = rows[2].eventKey;
  assert.equal(compareReleaseHistory(rows, existing).duplicate, 1);
});
const config = { accessToken: "fixture-only-not-a-real-credential", userId: "456", entityId: "entity" };
const identity = { id: 456, site_id: "MLC", tags: [] };
const providerConfig = { include_withdrawal_at_end: true, check_available_balance: true, separator: ";", columns: RELEASE_COLUMNS.map(key => ({ key })) };
const providerReport = { id: 123, user_id: 456, account_id: 789, file_name: report.fileName, begin_date: report.beginDate, end_date: report.endDate, status: "enabled", currency_id: "CLP", format: "CSV" };
const list = (rows = [providerReport], total = rows.length, offset = 0) => ({ results: rows, paging: { total, offset, limit: 50 } });
function transport(responses) {
  const calls = [];
  return { calls, fetch: async (url, init) => {
    calls.push({ url, init }); const response = responses.shift(); assert.notEqual(response, undefined, "Unexpected request");
    return response instanceof Response ? response : new Response(JSON.stringify(response), { headers: { "Content-Type": "application/json" } });
  } };
}
test("read-only adapter verifies owner and full config, uses fixed HTTPS paths and hides secrets", async () => {
  const mock = transport([identity, providerConfig, list(), list(), new Response("CSV")]);
  const session = await releaseReportSession("entity", config, mock.fetch);
  assert.deepEqual(await session.list(), [report]);
  assert.equal(new TextDecoder().decode((await session.download("123")).bytes), "CSV");
  assert.ok(!JSON.stringify(session).includes(config.accessToken));
  for (const { url, init } of mock.calls) {
    assert.equal(init.method, "GET"); assert.equal(init.redirect, "error"); assert.ok(url.startsWith("https://api.mercadopago.com/")); assert.ok(!url.includes(config.accessToken));
  }
});
for (const [name, responses] of [
  ["different user", [{ ...identity, id: 999 }]], ["test account", [{ ...identity, tags: ["test_user"] }]],
  ["withdrawals excluded", [identity, { ...providerConfig, include_withdrawal_at_end: false }]],
  ["missing currency column", [identity, { ...providerConfig, columns: [] }]],
]) test(`blocks ${name}`, async () => { const mock = transport(responses); await assert.rejects(releaseReportSession("entity", config, mock.fetch)); });
for (const [name, page] of [
  ["foreign report", list([{ ...providerReport, user_id: 999 }])],
  ["path traversal", list([{ ...providerReport, file_name: "../../secret.csv" }])],
  ["truncation", list([providerReport], 100)], ["unexpected offset", list([providerReport], 1, 50)],
]) test(`list fails closed on ${name}`, async () => { const mock = transport([identity, providerConfig, page]); const session = await releaseReportSession("entity", config, mock.fetch); await assert.rejects(session.list()); });
test("no arbitrary URL or pending download", async () => {
  const mock = transport([identity, providerConfig, list([{ ...providerReport, status: "pending" }]), list()]);
  const session = await releaseReportSession("entity", config, mock.fetch);
  await assert.rejects(session.download("123")); await assert.rejects(session.download("https://evil.invalid")); assert.equal(mock.calls.length, 4);
});
test("HTTP error and network exceptions do not leak tokens", async () => {
  for (const fetcher of [async () => new Response(config.accessToken, { status: 401 }), async () => { throw Error(config.accessToken); }]) {
    await assert.rejects(releaseReportSession("entity", config, fetcher), error => !error.message.includes(config.accessToken));
  }
});
test("review route cannot post, confirm imports, change bank accounts or reconcile", async () => {
  const source = await readFile(new URL("../supabase/functions/accounting-center/index.ts", import.meta.url), "utf8");
  const route = source.slice(source.indexOf('if ((route === "mercado-pago/reports"'), source.indexOf('if (route === "facto/foreign-documentary-review"'));
  assert.match(route, /requirePermission\(profile, "config"\)/);
  const review = source.slice(source.indexOf("async function reviewMercadoPagoRelease"), source.indexOf("async function previewImport"));
  assert.doesNotMatch(review, /postBank|confirmImport|rpc\(|ensureBankAccount|patchRows|upsertRows|deleteRows/);
  assert.match(review, /accounting_audit_events/); assert.match(review, /preview_only: true/);
});
