import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkMercadoPagoConnection, MercadoPagoConnectionError } from "../supabase/functions/accounting-center/mercado-pago-connection.ts";

const entityId = "11111111-1111-4111-8111-111111111111";
const token = "test-fixture-only-not-a-real-credential";
const config = { accessToken: token, userId: "123456789", entityId };
const identity = { id: 123456789, site_id: "MLC", tags: [], email: "private@example.invalid", access_token: token };
const reportConfig = { columns: [{ key: "SOURCE_ID" }], include_withdraw: true, access_token: token };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const now = () => new Date("2026-12-11T17:00:00Z");

function transport(responses = [identity, reportConfig]) {
  const calls = [];
  return { calls, fetch: async (url, init) => {
    calls.push({ url, init });
    const response = responses[calls.length - 1];
    assert.ok(response !== undefined, "Unexpected additional API request");
    return response instanceof Response ? response : json(response);
  } };
}

test("unconfigured integration makes no API calls", async () => {
  for (const missing of ["accessToken", "entityId", "userId"]) {
    const mock = transport();
    const result = await checkMercadoPagoConnection(entityId, { ...config, [missing]: "" }, { fetch: mock.fetch, now });
    assert.equal(result.status, "not_configured");
    assert.equal(result.account, null);
    assert.equal(mock.calls.length, 0);
  }
});

test("identity and reports use GET, fixed HTTPS hosts, headers and no redirects", async () => {
  const mock = transport();
  const result = await checkMercadoPagoConnection(entityId, config, { fetch: mock.fetch, now });
  assert.deepEqual(mock.calls.map(call => call.url), [
    "https://api.mercadolibre.com/users/me", "https://api.mercadopago.com/v1/account/settlement_report/config",
  ]);
  for (const { url, init } of mock.calls) {
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.body, undefined);
    assert.equal(init.headers.Authorization, `Bearer ${token}`);
    assert.ok(!url.includes(token));
  }
  assert.deepEqual(result, {
    status: "verified", checkedAt: now().toISOString(), mode: "read_only",
    account: { id: config.userId, siteId: "MLC" }, reports: { configurationReadVerified: true, includesWithdrawals: true },
  });
  assert.ok(!JSON.stringify(result).includes(token));
  assert.ok(!JSON.stringify(result).includes("private@example.invalid"));
});

test("wrong entity and malformed configuration fail before the provider call", async () => {
  for (const [entity, changes, status] of [
    ["other-entity", {}, 403], [entityId, { userId: "123?token=secret" }, 503],
    [entityId, { accessToken: "invalid\r\nheader" }, 503],
  ]) {
    const mock = transport();
    await assert.rejects(checkMercadoPagoConnection(entity, { ...config, ...changes }, { fetch: mock.fetch }), error => error.status === status);
    assert.equal(mock.calls.length, 0);
  }
});

test("different owner, foreign site, test user or unsafe numeric ID cannot access reports", async () => {
  for (const changes of [{ id: 999 }, { site_id: "MLA" }, { tags: ["test_user"] }, { id: Number.MAX_SAFE_INTEGER + 1 }, { id: null }]) {
    const mock = transport([{ ...identity, ...changes }]);
    await assert.rejects(checkMercadoPagoConnection(entityId, config, { fetch: mock.fetch }), error => error.status === 409);
    assert.equal(mock.calls.length, 1);
  }
});

for (const status of [401, 403, 429, 500]) {
  test(`provider HTTP ${status} returns a controlled error without its payload`, async () => {
    const mock = transport([json({ message: `sensitive ${token}` }, status)]);
    await assert.rejects(checkMercadoPagoConnection(entityId, config, { fetch: mock.fetch }), error => {
      assert.ok(error instanceof MercadoPagoConnectionError);
      assert.equal(error.status, status === 429 ? 503 : 502);
      assert.ok(!error.message.includes(token));
      return true;
    });
    assert.equal(mock.calls.length, 1);
  });
}

test("report authorization failure does not count as a verified connection", async () => {
  const mock = transport([identity, json({ message: token }, 403)]);
  await assert.rejects(checkMercadoPagoConnection(entityId, config, { fetch: mock.fetch }), error => error.status === 502);
});

test("network errors and redirects do not expose request or token details", async () => {
  await assert.rejects(checkMercadoPagoConnection(entityId, config, {
    fetch: async () => { throw new Error(`redirect to https://evil.invalid/${token}`); },
  }), error => error.status === 502 && !error.message.includes(token) && !error.message.includes("evil"));
});

test("bounded timeout aborts the provider request", async () => {
  await assert.rejects(checkMercadoPagoConnection(entityId, config, { timeoutMs: 5,
    fetch: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error(token)), { once: true });
    }),
  }), error => error.status === 504 && !error.message.includes(token));
});

test("malformed, oversized, non-JSON and unsupported provider payloads fail closed", async () => {
  for (const response of [
    new Response("broken json", { headers: { "Content-Type": "application/json" } }),
    new Response("<html>Login</html>", { headers: { "Content-Type": "text/html" } }),
    json({ padding: "a".repeat(65537) }), json([]), json(null),
  ]) {
    const mock = transport([response]);
    await assert.rejects(checkMercadoPagoConnection(entityId, config, { fetch: mock.fetch }), error => error.status === 502);
    assert.equal(mock.calls.length, 1);
  }
  for (const invalid of [{}, { columns: [] }, { columns: [null] }]) {
    const mock = transport([identity, invalid]);
    await assert.rejects(checkMercadoPagoConnection(entityId, config, { fetch: mock.fetch }), error => error.status === 502);
  }
});

test("unknown withdrawal coverage is never assumed complete", async () => {
  const mock = transport([identity, { columns: reportConfig.columns }]);
  const result = await checkMercadoPagoConnection(entityId, config, { fetch: mock.fetch });
  assert.equal(result.reports.includesWithdrawals, null);
});

test("route uses existing administrator permission, active entity and server-only credentials", async () => {
  const source = await readFile(new URL("../supabase/functions/accounting-center/index.ts", import.meta.url), "utf8");
  const route = source.slice(source.indexOf('if (route === "mercado-pago/connection"'), source.indexOf('if (route === "facto/foreign-review-options"'));
  assert.match(route, /request.method === "GET"/);
  assert.match(route, /requirePermission\(profile, "config"\)/);
  assert.match(route, /accounting_entities.*active=eq.true/);
  assert.match(route, /Deno.env.get\("MERCADOPAGO_ACCESS_TOKEN"\)/);
  assert.match(route, /Cache-Control.*no-store/);
  assert.doesNotMatch(route, /insertRows|patchRows|deleteRows|rpc\(/);
  assert.ok(source.indexOf('if (!profile?.active)') < source.indexOf('if (route === "mercado-pago/connection"'));
  const roleSource = source.slice(source.indexOf('const rolePermissions'), source.indexOf('Deno.serve'));
  assert.match(roleSource, /administrador: new Set\(\[.*"config"/);
  assert.doesNotMatch(roleSource, /(?:finanzas|vendedor|visualizador):[^\n]*"config"/);
  const page = await readFile(new URL("../src/modules/accounting/MercadoPagoConnectionPanel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /ACCESS_TOKEN|localStorage|sessionStorage|<input/);
  assert.match(page, /MercadoPagoReportsPanel entityId=/);
});
