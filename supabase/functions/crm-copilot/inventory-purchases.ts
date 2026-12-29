import { numeric, object, rows, type Row } from "./contracts.ts";

// Approval 2026-12-29: only these exact company/document/line/product/cost combinations.
// No prices, customer records or document payloads in the repository. The ceiling
// prevents applying the reviewed lot to more units than were still in stock.
const reviewed = new Map<string, number>([
  ["0011fd0f88961d25eca09a08caa4f46d85266c8b72a0026404c86d98bf0c181e", 45],
  ["038d2dad69ad278ea6d99252bba32f62d504054148d2aef3c26af20a21eeac4f", 100],
  ["065f2e40ec28678026db4c899e8e91069b19d1cd043f8ef47825773edb9f55a4", 72],
  ["23e714f2012ba8c06324a052c99f3c64a925a2b9b5474c374e0ba05444e95184", 50],
  ["270cc20522c69a4d0f125b6568b964cb8ffccc4ee270e67db7be6d17c2b1ada0", 71],
  ["46e1ca4bb824092a3d4a64518f73d5b5682ae29214c25cc36798e1bfe724aa17", 1000],
  ["4b71530458937991d470ab46dc3dcf66e50b5bdf7c8a530924eddf82f2923a39", 1000],
  ["59ea438413954287d3bd1b6466e037e9baf85f364805e12b1358625db7d213a2", 20],
  ["631e842204cdd06980df051ed18a5091b2d8689b6da62bf0fba7894eb6a48999", 100],
  ["7013b4ca4072c3f35fbaa0a63e601373e5385e7cdd0f02ed67152fd450474255", 25],
  ["7028442a408f32a32cbfab2d20358f95b400951323a54300e7c7e8dee868c1e7", 30],
  ["73287dd8709dd7ad1bd68b990fb0df013da295b5c8ad196de3007d920150d1c8", 55],
  ["771019d027ddc479528f993ec9be07fa2e18abd9f222e965b8686ff9087683dd", 44],
  ["7acd4b3b8327fd15d34921289fb8c012293583f317a946f40dba4a092ec3a54e", 35],
  ["7d852058eb7abce639761e12aa0e6744254093341fffacad57058fa0a0a6121b", 325],
  ["82179f5379f8f73bb4ac182e81d7b3accd0914f40a0fab1eb60dd427fce232f4", 40],
  ["86c28ac6a6ce6f6c42c27fb28b4ec5c6dc399db017051e552520edef9bc5f3fe", 95],
  ["c2dae7240ba3bc1c3961c5584c4ad3c97c53e0f6a968bb2415d9e871a0789aa5", 7],
  ["c43537a7b26498906c7a26ee48f21bf8a4947a6fe3e78f3ee97f7acb9de10e10", 105],
  ["ceb7868d60e593135daa70064a7e0a5177cb2092f93a53f9bd645556a47a17a1", 100],
  ["e91fd92bafd0c4d5ce79cf44ebc6695c6f3c3e925bdef9dd547950075081b709", 30],
  ["ea7ff2028d0017212735bb4fd3be3de37c7410fe6d95daa009bcedff106e54b9", 5],
  ["ec185b5903cbbf7c35f7d7c342b5b56526f5e575b1d9c6e82b2165b6973279ee", 1],
  ["f377ec9f792d68b9505a823b1623e61e7e64d7b2f55de6a9dc1a7950c8bb488f", 185],
  ["f66c8c4aa29ff41743c7b463d523c93e0c5c80a1a3a058cbe1b97f3d5a31a952", 37],
  ["faaf2e25958b83433363647504faff550130f6bc5a6a235b3643b5b4359ed966", 8],
  ["fcce21e24c66e28fa9564926db9180713b3e5cf395f99f6314df317e0f2cce7a", 65],
]);

export type PurchaseReference = { folio: string; date: string; unit: number; ceiling: number; comparison: boolean };

const key = (v: unknown) => String(v ?? "").trim().toUpperCase();

export async function reviewKey(fields: string[]) {
  if (fields.some(field => !field || field.includes("\u001f"))) return "";
  const bytes = new TextEncoder().encode(fields.join("\u001f"));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
}

export async function reviewedPurchases(
  entity: string, details: Row[], documents: Row[], approvals: ReadonlyMap<string, number> = reviewed,
) {
  const result = new Map<string, PurchaseReference>();
  const latest = new Map<string, { doc: Row; line: Row; ambiguous: boolean }>();
  for (const doc of documents) {
    if (doc.entity_id !== entity || doc.source_type !== "FACTO" || doc.document_type !== "purchase_document") continue;
    if (!Array.isArray(doc.lines) || !doc.lines.length || !/^\d{4}-\d\d-\d\d$/.test(String(doc.issued_on))) return result;
    for (const line of rows(doc.lines)) {
      const name = key(line.line_description);
      if (!name) continue;
      const old = latest.get(name);
      // Never revert to a previous receipt if the latest one changes or is invalid.
      if (!old || String(old.doc.issued_on) < String(doc.issued_on)) latest.set(name, { doc, line, ambiguous: false });
      else if (old.doc.issued_on === doc.issued_on) old.ambiguous = true;
    }
  }
  const counts = new Map<string, number>();
  for (const { payload } of details) {
    const p = object(payload);
    for (const id of ["sku:" + key(p.sku), "name:" + key(p.name)]) counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const detail of details) {
    const p = object(detail.payload), name = key(p.name), sku = key(p.sku), match = latest.get(name);
    if (!match || match.ambiguous || counts.get("name:" + name) !== 1 || counts.get("sku:" + sku) !== 1 ||
      !detail.external_id || String(detail.external_id) !== String(p.product_id)) continue;
    const { doc, line } = match;
    if (doc.currency !== "CLP" || !["posted", "validated"].includes(String(doc.status))) continue;
    const unit = numeric(line.unit_price), qty = numeric(line.quantity), cost = object(p.cost);
    if (!unit || unit <= 0 || !Number.isSafeInteger(unit) || !qty || qty <= 0 || !Number.isSafeInteger(qty)) continue;
    if (cost.currency_id != null || cost.value === undefined) continue;
    const fingerprint = await reviewKey([entity, String(doc.external_id), String(doc.folio), String(doc.issued_on),
      String(detail.external_id), sku, name, String(qty), String(unit), cost.value === null ? "-" : String(numeric(cost.value))]);
    const ceiling = approvals.get(fingerprint);
    if (ceiling && ceiling <= qty) result.set(sku, {
      folio: String(doc.folio), date: String(doc.issued_on), unit, ceiling, comparison: cost.value !== null,
    });
  }
  return result;
}
