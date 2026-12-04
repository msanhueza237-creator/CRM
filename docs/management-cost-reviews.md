# Management Cost Reviews

This addition keeps management estimates and confirmed credit-note facts separate
from historical accounting evidence. It never posts journals, inventory, refunds,
receipts or payments, and never modifies Facto.

## Storage and Access

Migration `20261204180706_accounting_management_cost_reviews.sql` creates one
append-only, RLS-protected review table and two service-only invoker functions.
Follow-up `20261204184620_fix_management_review_variable_names.sql` avoids a
PL/pgSQL name collision with the existing source document `source_id` column.
The SQL regression test includes that column and verifies the failed batch leaves
no review rows before applying the correction.
The existing authenticated `accounting-center` handler enforces the CRM `view`
permission for reads and `post` for preview/confirmation. The database independently
checks an active administrator/finance profile. Browser roles cannot access the
table or call the functions directly. No new environment variables are needed.

GET `management-cost-reviews?entityId=...` returns the latest review of each source.
Adding `sourceId` returns a draft built from the original source lines.
POST with `preview: true` validates a 1-50 document proposal and returns a review
key. POST with that key and `confirmed: true` revalidates current evidence and saves
the batch atomically. It locks sources in order, checks optimistic revisions and
returns the prior record for an identical request. Audit uses the authenticated
actor, never a caller-supplied actor.

The JSON upload format is `climactiva_management_cost_reviews_v1` with a `rows`
array conforming to the shared contract. Upload and preview do not apply data.

## Financial Rules

- CLP, validated active Facto sales only; all lines, quantities and net amounts
  must match. A 30% margin means a cost of 70% of sales **excluding VAT**.
- Current catalog cost is a management reference, not historical exact cost.
  A cost above the old sale price is retained, not reduced to force a profit.
- Linked credit notes, any existing cost/inventory journal movement, changed
  source evidence or incomplete line details prevent incompatible estimates.
- Annual/monthly management scenarios subtract only active estimates from the
  existing result. Booked amounts and exact-cost coverage remain unchanged.
- Later source changes or linked credit notes invalidate estimates; later cost
  movements exclude them, including drafts or reversals. Read failures are not zero.
- `price_only` records an amount-only correction without cost reversal.
- `undelivered` records an undelivered unit but retains the unresolved historical
  cost control. Neither kind creates inventory or confirms a monetary refund.

## Verification and Release

Run `node --test scripts/test-management-costs.mjs`,
`node scripts/typecheck-management-costs.mjs`, `npm run test:accounting`,
`node --experimental-transform-types --test scripts/test-credit-note-costs.mjs scripts/test-dashboard-sales.mjs scripts/test-dashboard-finance-resilience.mjs`,
`node scripts/test-management-costs-ui.mjs`, scoped ESLint and `npm run build`.
UI tests start a loopback Vite instance with synthetic credentials, intercept all
external requests and exercise desktop/mobile preview and confirmation. No real
financial operations are performed by tests.

Release only the new migration, `accounting-center/index.ts`,
`accounting-center/management-costs.ts`, the shared contract and frontend changes.
Verify production database structure and current backend hashes first; retain a
bounded copy of the previous function and a tag of the current frontend image.
Apply the migration in its transaction, then update only these function files and
restart the existing Edge Functions container. Publish the frontend through the
verified Dokploy app/production branch, not an assumed `main` branch.

If checks fail, stop before applying reviews. Restoring the previous function and
frontend image does not require deleting review data or rolling back financial
tables. Retain the additive table and review evidence. Rollback execution requires
the applicable operational authorization; do not reset the database or workers.
