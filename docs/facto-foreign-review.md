# Foreign Facto invoices: documentary review

The existing `crm-agent` integration batch projects received Facto type 57
invoices into `accounting_source_documents` as `purchase_document`, with both
`status` and `data_quality` set to `pending`. This makes them visible under
Finanzas > Fuentes > Compras internacionales recibidas without making them
postable, creating payables, payments, journals or inventory movements.

The projection still requires the verified company and direction, native
document identity, supplier identity, closed provider state, consistent totals,
known currency and an explicit exchange rate when not CLP. It preserves the
original payload. Reviewed/posted foreign sources are never downgraded, and
alternative API or workbook identities require review instead of duplication.
Updates retain the existing optimistic concurrency checks.

Deployment scope: `supabase/functions/crm-agent/facto-document-mirror.ts` only.
No schema, credentials, scheduled tasks, workers, frontend or Facto changes.
Backfill must use the existing authenticated
`POST /crm-agent/hub/integrations/records/batch` route with bounded, verified
Facto evidence, never direct SQL writes or a historical full synchronization.
Keep a private bounded backup and verify persisted pending states and protected
ledger/payment/inventory fingerprints afterward.

Tests: `node --experimental-strip-types --test scripts/test-facto-document-mirror.mjs scripts/test-facto-zero-total.mjs`,
`npm run test:accounting`, backend TypeScript check and `npm run build`.
The unchanged `Row`/database adapter types retain two pre-existing ESLint
`no-explicit-any` findings; all other configured rules pass for the changed file.
