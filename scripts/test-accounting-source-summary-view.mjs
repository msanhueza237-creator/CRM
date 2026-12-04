import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readSourceDocumentSummaries } from "../supabase/functions/accounting-center/source-document-read-model.ts";

test("source summary view preserves evidence, is read-only and is not exposed to browser roles", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table accounting_source_documents (
        id uuid primary key, entity_id uuid, source_type text, source_id text, source_key text,
        document_type text, external_id text, folio text, counterpart_tax_id text, counterpart_name text,
        issued_on date, due_on date, currency text, exchange_rate numeric, net_amount numeric,
        tax_amount numeric, exempt_amount numeric, total_amount numeric, total_clp numeric,
        status text, data_quality text, raw_payload jsonb, source_created_at timestamptz,
        source_updated_at timestamptz, observed_at timestamptz, created_at timestamptz, updated_at timestamptz,
        foreign_trade_operation_id uuid, documentary_review jsonb
      );
      alter table accounting_source_documents enable row level security;
      grant select on accounting_source_documents to service_role;
      create policy own_entity on accounting_source_documents for select to service_role
        using (entity_id = '00000000-0000-4000-8000-000000000001'::uuid);
    `);
    const migration = await readFile(new URL("../supabase/migrations/20261204150221_accounting_source_document_summaries.sql", import.meta.url), "utf8");
    await db.exec(migration);
    const payloads = [
      { electronic_document: { pdf: "P".repeat(115000) }, header: { document_id: 100, received_issued_flag: 1, references: [{ reference_number: 10 }] }, details: [{ quantity: 3 }], totals: { net_amount: 123 } },
      { data: { electronic_document: "file", document: { electronic_document: "file", header: { taxbureau_validation_status: "3" } } }, document: { electronic_document: "file", other: "kept" }, evidence: "Facto Excel complementario", normalized_data: { direction: "purchase" } },
      { data: "legacy", document: null, header: { references: [] } },
      null,
    ];
    for (const [index, payload] of payloads.entries()) await db.query(`insert into accounting_source_documents
      (id,entity_id,folio,currency,total_clp,net_amount,raw_payload,documentary_review)
      values ($1,$2,$3,'CLP',123,123,$4,$5)`, [
      `00000000-0000-4000-8000-00000000001${index}`,
      `00000000-0000-4000-8000-00000000000${index === 3 ? 2 : 1}`,
      `folio-${index}`, JSON.stringify(payload), JSON.stringify({ reviewed: true }),
    ]);
    const originals = (await db.query("select * from accounting_source_documents order by id")).rows;
    const projected = (await db.query("select * from accounting_source_document_summaries order by id")).rows;
    const strip = value => Array.isArray(value) ? value.map(strip) : value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "electronic_document").map(([key, child]) => [key, strip(child)])) : value;
    const read = await readSourceDocumentSummaries(async path => {
      assert.ok(path.startsWith("accounting_source_document_summaries?"));
      return projected;
    }, "entity");
    assert.deepEqual(read, originals.map(row => ({ ...row, raw_payload: strip(row.raw_payload) })));
    assert.deepEqual((await db.query("select * from accounting_source_documents order by id")).rows, originals);
    assert.ok(JSON.stringify(projected).length < JSON.stringify(originals).length / 10);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query("select * from accounting_source_document_summaries"), /permission denied/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    assert.equal((await db.query("select * from accounting_source_document_summaries")).rows.length, 3, "security_invoker respects underlying RLS");
    await assert.rejects(db.exec("update accounting_source_document_summaries set total_clp=0"), /permission denied/);
    await assert.rejects(db.exec("delete from accounting_source_document_summaries"), /permission denied/);
    await db.exec("reset role");
  } finally { await db.close(); }
});
