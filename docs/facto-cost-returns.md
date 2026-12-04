# Reviewed merchandise cost returns

The Facto document view uses the existing cost importer for sales and a separate
review for credit notes. Both use the authenticated accounting service and the
existing journal posting and audit mechanisms. No database migration is needed.

`POST facto/cost-return-review` requires the accounting `post` permission.
Preview requests (`preview: true`) are read-only. Confirmation requires the
returned `reviewKey` and `confirmed: true`. An older backend cannot interpret
the new preview route as a legacy write. The old `facto/cost-entry` route rejects
unreviewed credit notes.

The review requires a validated, SII-accepted CLP note, one exact matching
invoice, balanced original cost, an open period and documented evidence.
The default `saleable_return` mode also requires explicit confirmation that
the goods physically returned and are saleable.
Damaged goods under review, estimates, inconsistent references, unbalanced
costs, drafts and existing note costs are not accepted. Confirmation reloads
the financial evidence and refuses a stale preview.

The entry debits inventory and credits cost of sales at the note's date. It
does not post revenue, VAT, payments, banks or physical stock movements.
Persisted source, date, status, amount and balanced lines are checked before
reporting success. The existing credit-note read model updates the dashboard
from this linked journal entry rather than subtracting the amount again.

## Conservative concurrency boundary

The controlled path uses `facto-cost-return:<invoiceId>` with the existing
database unique constraint on entity and idempotency key. Only one independent
controlled return can be registered per invoice through this version. Two
simultaneous notes cannot each consume the same original cost through this path.
A further note or an existing partial/reversed registration requires joint
reconciliation; it must not be forced with another key. Manual journal changes
remain a separate authorized accounting workflow.

The CRM does not read the Facto journal through its document API. Evidence of
the source journal and physical disposition must be independently verified by
the authorized reviewer. The default physical-return mode must not invent a
reversal absent from Facto or resolve a global adjustment without a breakdown.

## Goods Never Delivered

`kind: "undelivered"` is a separate CRM accounting correction, not an imported
Facto reversal. It requires `saleableReturnConfirmed: false`,
`notDeliveredConfirmed: true`, `historicalAllocationConfirmed: true`, and a
positive whole-peso `historicalUnitCostClp`. Only a partial, single-line note
is supported. Its exact product description must occur once on the invoice;
the note quantity cannot exceed the original, and quantity times historical
unit cost must equal the proposed correction. No proportional sales estimate.

The latest existing management review must confirm non-delivery for the same
entity and note, with unchanged note and invoice snapshots. Its ID/revision,
product, quantity and unit cost enter the preview key and audit. Stale facts,
missing reviews and an old backend fail closed. Human reviewers must reconcile
the complete invoice cost allocation to its historical ledger; the application
does not claim to extract that evidence automatically.

The entry identifies itself as a CRM non-delivery correction, carries the
`verified_historical_undelivered_adjustment` policy, and logs
`facto.undelivered_cost_adjusted`. It uses the same invoice-wide uniqueness and
cost bounds as physical returns. It does not change Facto, warehouse quantities,
sales, VAT, banks or refunds. There is no migration or new service.

For a missing original invoice cost, `facto/cost-entry` requires explicit
`originalCostOnlyConfirmed: true` when related partial/text notes exist.
Cancellations, ambiguous/invalid notes, and pre-existing cost/inventory
movements in the invoice or its notes block this path. Importing the original
cost never marks its credit notes as resolved. If a later correction fails,
the genuine original cost remains and the credit-note warning stays visible.
Posting the original may change its source status from validated to posted.
If that invalidates an existing management snapshot, explicitly re-review
the unchanged note facts through the management UI before adjusting the note;
never bypass or silently rewrite the stale snapshot.

Tests: `node --experimental-strip-types --test scripts/test-facto-cost-return.mjs
scripts/test-facto-cost-evidence.mjs scripts/test-verified-facto-cost-ui.mjs
scripts/test-facto-posting-review.mjs scripts/test-dashboard-sales.mjs`.

`node scripts/serve-facto-return-fixture.mjs` serves an isolated UI fixture on
a random loopback port for browser testing. It uses fictional documents and
a mocked API, with outbound connections blocked by CSP. It covers explicit
confirmation, stale previews, old backend rejection and refresh failure.
Stop the fixture after testing; it is not a production service.
