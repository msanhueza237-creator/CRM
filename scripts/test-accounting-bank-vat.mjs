import { test } from "node:test";
import assert from "node:assert/strict";
import { bankPurchaseConflict, bankVatConflict } from "../supabase/functions/accounting-center/bank-vat-review.ts";

const base = {
  id: "doc", entity_id: "org", source_type: "FACTO", document_type: "purchase_invoice",
  counterpart_tax_id: "97.018.000-1", folio: "713", status: "validated", data_quality: "validated",
  currency: "CLP", net_amount: 10000, tax_amount: 1900, total_amount: 11900,
  raw_payload: { received_issued_flag: 0, document_type_taxbureau: 33 },
};
const entry = { id: "draft", entity_id: "org", source_type: "MANUAL", reference: "IVA26-SCOTIA-713", status: "pending_review", currency: "CLP" };
const line = (code, debit_clp, credit_clp) => ({ debit_clp, credit_clp, accounting_accounts: { code, entity_id: "org" } });
const lines = [line("1.1.30", 1900, 0), line("6.1.02", 0, 1900)];

function reader({ manual = entry, claims = [manual], docs = [base], linked = [], rows = lines } = {}) {
  return async path => {
    const [table, query] = path.split("?");
    const p = new URLSearchParams(query);
    if (table === "accounting_journal_lines") {
      assert.equal(p.get("entry_id"), "eq.draft");
      return rows;
    }
    if (table === "accounting_journal_entries" && p.has("id")) {
      assert.equal(p.get("id"), "eq.draft");
      return [manual];
    }
    assert.equal(p.get("entity_id"), "eq.org");
    assert.equal(p.has("entry_date"), false);
    if (table === "accounting_source_documents") {
      assert.equal(p.get("folio"), "eq.713");
      assert.equal(p.get("document_type"), "eq.purchase_invoice");
      return docs;
    }
    assert.equal(table, "accounting_journal_entries");
    if (p.has("or")) {
      assert.equal(p.get("or"), "(source_document_id.eq.doc,idempotency_key.eq.facto-document:doc)");
      return linked;
    }
    assert.equal(p.get("reference"), "ilike.IVA*-SCOTIA-713");
    assert.equal(p.get("status"), "neq.voided");
    return claims;
  };
}

test("La carga individual y por lote encuentra un ajuste fuera del mes de emisión", async () => {
  for (const status of ["posted", "pending_review", "reversed"]) {
    assert.match(await bankPurchaseConflict(reader({ manual: { ...entry, status } }), base), /ajuste de IVA/);
  }
  assert.equal(await bankPurchaseConflict(reader({ claims: [] }), base), undefined);
});

test("El folio de otro proveedor o de una venta no reserva esta compra", async () => {
  const unrelated = { ...base, counterpart_tax_id: "11111111-1" };
  for (const doc of [unrelated, { ...base, document_type: "sales_invoice" }, { ...base, document_type: "purchase_credit_note" }]) {
    assert.equal(await bankPurchaseConflict(assert.fail, doc), undefined);
  }
  assert.equal(await bankVatConflict(reader({ docs: [unrelated, base] }), entry.id), undefined);
  assert.equal(await bankVatConflict(reader({ manual: { ...entry, reference: "Otro asiento" } }), entry.id), undefined);
});

test("El IVA se separa de gasto bruto o de la transitoria, sin otra salida bancaria", async () => {
  for (const contra of ["6.1.02", "1.1.99"]) {
    const rows = [line(contra, 0, "1900.0000"), lines[0]];
    assert.equal(await bankVatConflict(reader({ rows }), entry.id), undefined);
  }
  for (const rows of [[], [...lines, lines[0]], [lines[0], line("1.1.02", 0, 1900)],
    [line("1.1.30", 1899, 0), line("1.1.99", 0, 1899)], [line("1.1.99", 1900, 0), lines[1]]]) {
    assert.match(await bankVatConflict(reader({ rows }), entry.id), /importe/);
  }
});

test("Facturas duplicadas, rechazadas, ya contabilizadas o con datos inconsistentes bloquean el ajuste", async () => {
  for (const docs of [[], [base, base], [{ ...base, status: "posted" }], [{ ...base, currency: "USD" }],
    [{ ...base, raw_payload: { taxbureau_validation_status: "5" } }], [{ ...base, total_amount: 11901 }]]) {
    assert.match(await bankVatConflict(reader({ docs }), entry.id), /factura válida/);
  }
  assert.match(await bankVatConflict(reader({ claims: [entry, { ...entry, id: "other" }] }), entry.id), /otro ajuste/);
  assert.match(await bankVatConflict(reader({ linked: [{ id: "other" }] }), entry.id), /asiento vinculado/);
  await assert.rejects(bankPurchaseConflict(async () => { throw Error("Sin conexión"); }, base), /Sin conexión/);
});
