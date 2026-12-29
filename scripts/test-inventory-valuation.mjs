import assert from "node:assert/strict";
import test from "node:test";
import { inventoryValuation } from "../supabase/functions/crm-copilot/inventory-valuation.ts";
import { reviewedPurchases, reviewKey } from "../supabase/functions/crm-copilot/inventory-purchases.ts";
import { factoCurrencies } from "../supabase/functions/crm-copilot/product-prices.ts";
import { CopilotSources } from "../supabase/functions/crm-copilot/sources.ts";
import { ToolRegistry } from "../supabase/functions/crm-copilot/tool-registry.ts";
import { centralHandler } from "../supabase/functions/crm-copilot/central.ts";
import { runOrchestrator as runCoreOrchestrator } from "../supabase/functions/crm-copilot/orchestrator.ts";
import { offlineRouter } from "./fixtures/offline-model-router.mjs";

const runOrchestrator = options => runCoreOrchestrator({ ...options, modelRouter: offlineRouter(options) });

const stamp = "2026-09-15T12:00:00Z";
function detail(id, stock = 2, cost = 100, currency = "39") {
  return { id: String(id), external_id: String(id), updated_at: stamp, payload: { sku: `ST-${id}`, name: `Bomba de vacio ${id}`, product_id: id,
    inventories: stock === null ? {} : { details: [{ product_location_id: 1, available_quantity: String(stock) }] },
    cost: { value: String(cost), currency_id: currency }, price: [{ product_price_list_id: "1", currency_id: "39", unit_net: "250.500000" }] } };
}
function calculate(details, { args = {}, catalog = [], snapshots = [], confirmations = {}, finance = true } = {}) {
  return inventoryValuation(snapshots, details, catalog, args, factoCurrencies(), confirmations, finance);
}
function fixture(role = "administrador", details = Array.from({ length: 52 }, (_, i) => detail(i + 1)), catalog = [], snapshots = []) {
  const accesses = [];
  const fetcher = async (input, init) => {
    const url = new URL(input); accesses.push({ url: url.toString(), method: init?.method || "GET" });
    let values = [];
    if (url.pathname.endsWith("facto_inventory_status")) values = snapshots;
    if (url.pathname.endsWith("content_products")) values = catalog;
    if (url.pathname.endsWith("integration_records")) values = url.searchParams.get("resource") === "eq.product_details" ? details : [];
    if (url.pathname.endsWith("accounting_entities")) values = url.searchParams.has("active") ? [{ id: "entity" }] : [{ confirmations: {} }];
    const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit") || 10000);
    return new Response(JSON.stringify(values.slice(offset, offset + limit)), { headers: { "content-range": `0-499/${values.length}`, "content-type": "application/json" } });
  };
  const config = { url: "https://fixture.invalid", anonKey: "anon", serviceRoleKey: "service" };
  const actor = { id: "actor", role, accessToken: "user" };
  return { registry: new ToolRegistry(new CopilotSources(config, actor, undefined, fetcher)), accesses, fetcher, config, actor };
}

test("Compras revisadas: referencia solo si falta costo, comparacion no aditiva y precedencia de ficha", async () => {
  const a = detail(1, 3), b = detail(2, 4);
  a.payload.cost = { value: null, currency_id: null };
  b.payload.cost.currency_id = null;
  const lines = [a, b].map(r => ({ line_description: r.payload.name, quantity: "10.0000", unit_price: "150.00" }));
  const doc = { entity_id: "e", external_id: "doc", source_type: "FACTO", document_type: "purchase_document",
    status: "validated", folio: "10", issued_on: "2026-08-10", currency: "CLP", lines };
  const approvals = new Map();
  for (const r of [a, b]) approvals.set(await reviewKey(["e", "doc", "10", doc.issued_on, r.external_id,
    r.payload.sku, r.payload.name.toUpperCase(), "10", "150", r === a ? "-" : "100"]), 4);
  const run = async (items = [a,b], docs = [doc], args = {}, finance = true, policy = "facto") =>
    inventoryValuation([], items, [], args, factoCurrencies(), {}, finance, policy,
      await reviewedPurchases("e", items, docs, approvals));
  const result = await run();
  const total = result.totals.by_currency[0];
  assert.equal(total.cost_reference, 850);
  assert.equal(total.cost_verified, null);
  assert.equal(total.purchase_reference, 450);
  assert.equal(total.comparison_catalog, 400);
  assert.equal(total.comparison_purchase, 600);
  assert.equal(result.records[0].unit_cost, null);
  assert.equal(result.records[0].cost_status, "purchase_reference");
  assert.equal(result.records[1].cost_reference_value, 400);
  assert.equal(result.totals.missing_cost_products, 0);
  assert.equal(result.totals.missing_confirmed_cost_products, 2);
  assert.equal(result.complete, false);
  assert.equal((await run([a,b], [doc], {query:"ST-1"})).totals.by_currency[0].cost_reference, 450);
  assert.doesNotMatch(JSON.stringify(await run([a,b], [doc], {}, false)), /purchase_|comparison_/);
  assert.doesNotMatch(JSON.stringify(await run([a,b], [doc], {}, true, "commercial")), /purchase_|comparison_/);
  for (const docs of [[doc,doc], [doc,{...doc,issued_on:"2026-09-01"}], [{...doc,entity_id:"other"}],
    [{...doc,status:"cancelled"}], [{...doc,currency:"USD"}], [{...doc,lines:[{...lines[0],unit_price:155}]}],
    [{...doc,lines:[...lines,lines[0]]}], [{...doc,lines:[]}], []]) {
    assert.equal((await run([a],docs)).records[0].cost_reference_value, null);
  }
  for (const qty of ["0","-1","5"]) {
    const changed = structuredClone(a);
    changed.payload.inventories.details[0].available_quantity = qty;
    assert.equal((await run([changed])).records[0].cost_reference_value, null);
  }
  const other = structuredClone(b);
  other.payload.name = a.payload.name;
  assert.equal((await reviewedPurchases("e", [a,other], [doc], approvals)).size, 0);
  assert.equal((await run([detail(1, 3, 200)])).records[0].cost_reference_value, 600);
  assert.equal((await run([a])).records[0].purchase_folio, "10");
});

test("Stock, costo y venta neta se calculan por SKU sin duplicar fuentes", () => {
  const computed = calculate([detail(1), detail(2, 3)], { snapshots: [{ external_id: "1", payload: { sku: "ST-1", source_product_id: 1, stock_known: true, available_units: 900 } }],
    catalog: [{ sku: "ST-1", name: "Bomba tienda", stock: 999, last_synced_at: stamp }] });
  assert.equal(computed.totals.available_units, 5);
  assert.equal(computed.totals.by_currency[0].cost_verified, 500);
  assert.equal(computed.totals.by_currency[0].net_sale_value, 1252.5);
  assert.equal(computed.records[0].net_price, 250.5, "No resta IVA una segunda vez al precio neto");
});

test("Los SKU retirados no vuelven por el catalogo ni duplican la valorizacion", () => {
  const snapshots = [
    { is_current: false, payload: { sku: " abc ", stock_known: true, available_units: 10 } },
    { is_current: true, payload: { sku: "ST-1", stock_known: true, available_units: 10 } },
  ];
  const catalog = [{ sku: "ABC", stock: 10, name: "Bomba anterior" }];
  const current = detail(1, 10), different = detail(2, 10);
  different.payload.name = current.payload.name;
  const result = calculate([current, different], { snapshots, catalog });
  assert.equal(result.totals.matched_products, 2);
  assert.equal(result.totals.available_units, 20);
  assert.equal(result.totals.by_currency[0].cost_verified, 2000);
  assert.equal(calculate([current], { snapshots, catalog, args: { query: "ABC" } }).totals.matched_products, 0);
});

test("Dashboard y Copiloto usan solo cantidades de Facto sin perder marcas ni el catalogo comercial", async () => {
  const details = [detail(1, 5), detail(2, -2), detail(3, 0)];
  const catalog = [
    { sku: "ST-1", brand: "Marca", stock: 900, last_synced_at: stamp },
    { sku: "ST-3", stock: 100, last_synced_at: stamp },
    { sku: "VENTA", stock: 18, last_synced_at: stamp },
    { sku: "PACK", variants: [{ sku: "VAR-1", stock_management: true, stock: 40 }, { sku: "VAR-2", stock_management: true, stock: 34 }], last_synced_at: stamp },
  ];
  const f = fixture("administrador", details, catalog);
  const read = async args => (await f.registry.execute("get_inventory_valuation", args)).data;
  const all = await read({ limit: 1 });
  assert.equal(all.totals.matched_products, 3);
  assert.equal(all.totals.available_units, 5);
  assert.equal(all.totals.known_net_units, 3);
  assert.equal(all.totals.negative_units, -2);
  assert.equal(all.totals.zero_stock_products, 1);
  assert.equal(all.totals.by_currency[0].cost_verified, 500);
  assert.equal((await read({ brand: "Marca" })).totals.available_units, 5);
  const negative = await read({ stock_filter: "negative" });
  assert.equal(negative.totals.available_units, 0);
  assert.equal(negative.totals.known_net_units, -2);
  assert.equal(negative.records[0].sku, "ST-2");
  assert.deepEqual(negative.totals.by_currency, []);
  assert.equal(calculate(details, { catalog }).totals.available_units, 97);
});

test("Facto sin cantidad no hereda stock de la tienda ni lo convierte en cero", async () => {
  const catalog = [{ sku: "ST-1", stock: 18, last_synced_at: stamp }];
  const details = [detail(1, null)];
  const f = fixture("administrador", details, catalog);
  const missing = await f.registry.execute("get_inventory_valuation", {});
  assert.equal(missing.data.totals.available_units, null);
  assert.equal(missing.data.totals.known_net_units, null);
  const mixed = fixture("administrador", [...details, detail(2, 12), detail(3, -2)], catalog);
  const partial = await mixed.registry.execute("get_inventory_valuation", {});
  assert.equal(partial.data.totals.known_net_units, 10);
  assert.equal(partial.data.totals.unknown_stock_products, 1);
  assert.equal(partial.status, "partial");
  assert.equal(missing.data.totals.unknown_stock_products, 1);
  const storeOnly = fixture("administrador", [], catalog);
  assert.equal((await storeOnly.registry.execute("get_inventory_valuation", {})).status, "unavailable");
  const snapshots = [{ is_current: true, payload: { sku: "ST-1", stock_known: true, available_units: 7 }, updated_at: stamp }];
  const fromSnapshot = fixture("administrador", details, catalog, snapshots);
  assert.equal((await fromSnapshot.registry.execute("get_inventory_valuation", {})).data.totals.available_units, 7);
});

test("Costos sin moneda son referenciales; nunca se mezclan USD con CLP", () => {
  const computed = calculate([detail(1), detail(2, 3, 120, null), detail(3, 4, 50, "5")]);
  const clp = computed.totals.by_currency.find(c => c.currency === "CLP"), usd = computed.totals.by_currency.find(c => c.currency === "USD");
  assert.equal(clp.cost_verified, 200); assert.equal(clp.cost_conditional, 360); assert.equal(clp.cost_reference, 560);
  assert.equal(usd.cost_verified, 200); assert.equal(usd.net_sale_value, null);
  assert.equal(computed.complete, false); assert.equal(computed.totals.conditional_cost_products, 1);
  const confirmed = calculate([detail(2, 3, 120, null)], { confirmations: { "ST-2": { source_product_id: "2", recorded_unit_cost: 120, currency: "CLP", confirmed_at: stamp } } });
  assert.equal(confirmed.totals.by_currency[0].cost_verified, 360);
  assert.equal(confirmed.totals.conditional_cost_products, 0);
});

test("Datos faltantes, cero y stock negativo no se inventan ni compensan inventario disponible", () => {
  const computed = calculate([detail(1, null), detail(2, 0), detail(3, -2), detail(4, 3, 0)]);
  assert.equal(computed.totals.available_units, 3); assert.equal(computed.totals.unknown_stock_products, 1);
  assert.equal(computed.totals.negative_stock_products, 1); assert.equal(computed.totals.zero_stock_products, 1);
  assert.equal(computed.totals.missing_cost_products, 1); assert.equal(computed.totals.by_currency[0].cost_reference, null);
  assert.equal(calculate([detail(1, null)]).totals.available_units, null);
  assert.equal(calculate([detail(1)], { args: { query: "no-existe" } }).totals.available_units, 0);
  assert.throws(() => calculate([]));
});

test("Filtros de nombre, marca y movimiento preservan el alcance completo", () => {
  const details = [detail(1), detail(2, 0), detail(3, 4)];
  const catalog = [{ sku: "ST-1", brand: "Super Stars" }, { sku: "ST-2", brand: "Super Stars" }, { sku: "ST-3", brand: "Otra" }];
  const filtered = calculate(details, { catalog, args: { brand: "super stars", stock_filter: "available" } });
  assert.equal(filtered.totals.matched_products, 1); assert.equal(filtered.totals.available_units, 2);
  assert.equal(calculate(details, { args: { query: "ST-3" } }).totals.available_units, 4);
  assert.equal(calculate(details, { args: { stock_filter: "without_movement" } }).totals.matched_products, 0, "Sin historial no significa sin movimiento");
  const snapshots = [{ payload: { sku: "ST-3", source_product_id: 3, sales_history_available: true, units_sold_observed: 0, sales_history_start: "2026-01-01", sales_history_end: "2026-08-31" } }];
  assert.equal(calculate(details, { snapshots, args: { stock_filter: "without_movement" } }).totals.available_units, 4);
});

test("Varias listas y SKU ambiguos nunca multiplican el stock ni la valorizacion", () => {
  const row = detail(1); row.payload.price.push({ ...row.payload.price[0], product_price_list_id: "2", unit_net: "300" });
  const computed = calculate([row]);
  assert.equal(computed.totals.available_units, 2); assert.equal(computed.totals.by_currency[0].cost_verified, 200);
  assert.equal(computed.totals.by_currency[0].net_sale_value, null);
  assert.equal(calculate([row], { args: { list_id: "2" } }).totals.by_currency[0].net_sale_value, 600);
  assert.equal(calculate([row, { ...row, external_id: "other" }]).totals.available_units, null);
});

test("Cantidades fraccionarias conservan precision monetaria", () => {
  const computed = calculate([detail(1, 0.1, 0.2), detail(2, 0.2, 0.1)]);
  assert.equal(computed.totals.available_units, 0.3);
  assert.equal(computed.totals.by_currency[0].cost_reference, 0.04);
});

test("El registro entrega totales sobre 52 productos incluso con paginas de 25", async () => {
  const f = fixture();
  const first = await f.registry.execute("get_inventory_valuation", { limit: 25 });
  const last = await f.registry.execute("get_inventory_valuation", { offset: 50, limit: 25 });
  assert.equal(first.status, "ok"); assert.equal(first.data.records.length, 25); assert.equal(last.data.records.length, 2);
  assert.deepEqual(first.data.totals, last.data.totals); assert.equal(first.data.totals.available_units, 104);
  assert.equal(first.data.totals.by_currency[0].cost_verified, 10400);
  assert.equal(first.coverage.nextOffset, 25); assert.equal(last.coverage.nextOffset, undefined);
  assert.equal(first.continuation.toolName, "get_inventory_valuation");
  assert.ok(f.accesses.some(a => a.url.includes("/facto_inventory_status?") && a.url.includes("is_current")));
  assert.ok(f.accesses.every(a => a.method === "GET"));
});

test("Lectura paginada del origen no trunca inventarios de mas de 500 SKU", async () => {
  const f = fixture("finanzas", Array.from({ length: 601 }, (_, i) => detail(i + 1)));
  const result = await f.registry.execute("get_inventory_valuation", {});
  assert.equal(result.data.totals.matched_products, 601); assert.equal(result.data.totals.available_units, 1202);
  assert.ok(f.accesses.some(a => a.url.includes("offset=500")));
});

test("Vendedores y visualizadores ven cantidades y venta, nunca costo ni moneda de costo", async () => {
  for (const role of ["vendedor", "visualizador"]) {
    const f = fixture(role), result = await f.registry.execute("get_inventory_valuation", {});
    assert.equal(result.data.totals.available_units, 104);
    assert.doesNotMatch(JSON.stringify(result.data), /unit_cost|cost_currency|cost_value|cost_reference|cost_verified|conditional_cost|missing_cost/);
    assert.ok(!f.accesses.some(a => a.url.includes("accounting_entities")));
    assert.equal((await f.registry.execute("get_inventory_valuation", { stock_filter: "without_cost" })).status, "forbidden");
  }
});

test("Endpoint de dashboard usa el mismo registro, sin IA, escrituras ni cache", async () => {
  const f = fixture(); const originalFetch = globalThis.fetch; globalThis.fetch = f.fetcher;
  try {
    const response = await centralHandler(new Request("https://crm.test/inventory?query=ST-1&limit=25"), f.config, f.actor, "trace", {});
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).data.totals.available_units, 2);
    assert.ok(f.accesses.every(a => a.method === "GET" && a.url.startsWith("https://fixture.invalid/rest/v1/")));
    assert.equal((await centralHandler(new Request("https://crm.test/inventory?limit=invalid"), f.config, f.actor, "trace", {})).status, 400);
  } finally { globalThis.fetch = originalFetch; }
});

test("Fallos de origen no se muestran como inventario total cero", async () => {
  const source = new CopilotSources({ url: "https://bad.invalid", anonKey: "a", serviceRoleKey: "s" }, { id: "a", role: "finanzas", accessToken: "t" }, undefined, async () => new Response("error", { status: 500 }));
  const result = await new ToolRegistry(source).execute("get_inventory_valuation", {});
  assert.equal(result.status, "unavailable"); assert.equal(result.data, null);
});

test("Copiloto comunica los totales calculados y no un costo inventado por el modelo", async () => {
  let turn = 0;
  const result = await runOrchestrator({ registry: fixture().registry, model: "fixture", apiKey: "test", message: "Dame el inventario total a costo", history: [], signal: new AbortController().signal, onTrace: async () => {}, fetcher: async () => new Response(JSON.stringify({ output: turn++ ? [{ type: "message", content: [{ type: "output_text", text: "El costo es 999 millones" }] }] : [{ type: "function_call", name: "get_inventory_valuation", arguments: "{}", call_id: "inventory" }] }), { headers: { "content-type": "application/json" } }) });
  assert.match(result.message, /104 unidades/); assert.match(result.message, /10\.400/); assert.doesNotMatch(result.message, /999 millones/);
});
