import assert from "node:assert/strict";
import { reviewStoreSales } from "../supabase/functions/accounting-center/store-sales-review.ts";

const issuer = "77.724.382-9";
const order = { number: "1", payment: "paid", status: "open", paid: "2026-07-01T01:00:00+0000",
  shipping: "delivered", rut: "12.345.678-5", total: "10000.80", currency: "CLP" };
const doc = { issuer, issued: "1", approval: "3", source_type: "FACTO", status: "posted", data_quality: "validated",
  document_type: "sales_invoice", folio: "501", issued_on: "2026-07-02", counterpart_tax_id: "123456785", currency: "CLP", total_clp: 10001 };
const review = (orders = [order], docs = [doc]) => reviewStoreSales(orders, docs, issuer, "2026-12-24");
assert.equal(review()[0].paidOn, "2026-06-30");
assert.deepEqual(review()[0].references, ["Factura 501"]);
assert.equal(review()[0].reason, "candidate");
assert.equal(review([order], [{...doc, document_type: "sales_receipt"}])[0].reason, "candidate");
assert(!JSON.stringify(review()).includes("12345678"));
assert.equal(review([{...order, payment: "refunded"}]).length, 0);
assert.equal(review([{...order, status: "cancelled"}])[0].reason, "cancelled");
assert.equal(review([{...order, rut: "12345"}])[0].reason, "identity");
assert.equal(review([{...order, paid: null}])[0].reason, "invalid");
assert.equal(review([{...order, currency: "USD"}])[0].amount, null);
assert.equal(review([{...order, shipping: "unpacked"}], [])[0].reason, "missing");
assert.equal(review([order], [{...doc, counterpart_tax_id: "111111111"}])[0].reason, "ambiguous");
assert.equal(review([order], [doc, {...doc, folio: "502"}])[0].reason, "ambiguous");
assert(review([order, {...order, number:"2"}]).every(r => r.reason === "ambiguous"));
assert.throws(() => review([order, order]));
for (const change of [{issued:"0"}, {approval:"5"}, {approval:null}, {status:"draft"}, {folio:""}, {data_quality:"inconsistent"},
  {issuer:"111111111"}, {document_type:"sales_credit_note"}, {document_type:"purchase_invoice"}, {currency:"USD"},
  {issued_on:"2026-06-01"}, {issued_on:"2026-08-22"}, {total_clp:9700}, {source_type:"other"}]) {
  assert.equal(review([order], [{...doc, ...change}])[0].reason, "missing", JSON.stringify(change));
}
const early = { ...doc, issued_on: "2026-06-28" };
assert.equal(review([{...order, created:"2026-06-27T10:00:00Z"}], [early])[0].reason, "candidate");
const credit = { ...doc, document_type:"sales_credit_note", folio:"82", refs:[{reference_number:501, document_type_taxbureau:"33"}] };
assert.equal(review([order], [{...doc, dte:"33"},credit])[0].reason, "credit");
assert.equal(review([order], [{...doc, dte:"39", document_type:"sales_receipt"},credit])[0].reason, "candidate");
const journalCase = (entry) => reviewStoreSales([{...order, gatewayId:"234"}], [{...doc,total_clp:8000}], issuer, "2026-12-24",
  [{reference:"TN 1 / F501 / 234", status:"posted", idempotency_key:"bank-reconciliation:abc", ...entry}])[0].reason;
assert.equal(journalCase({}), "journal");
assert.equal(journalCase({status:"reversed"}), "missing");
assert.equal(journalCase({reference:"TN 1 / F501 / 233"}), "missing");
assert.equal(journalCase({reference:"234"}), "missing");
console.log("OK: pedidos Tiendanube, folios Facto y controles contra duplicación.");
