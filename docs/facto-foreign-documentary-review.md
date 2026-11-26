# Facto Foreign Invoice Confirmation

The existing accounting-center now supports a separate documentary confirmation.
It does not claim that a CRM journal entry exists or that goods were received.
An administrator explicitly confirms that the invoices belong to an existing
import operation and reports that they were reviewed and accounted for in Facto.

## Scope

- Existing `accounting_source_documents`: two additive columns,
  `foreign_trade_operation_id` (restricted FK) and `documentary_review` (JSON).
- Existing `accounting_audit_events`: before/after state, actor, evidence note,
  operation, source identity, net value and correlation ID.
- `GET accounting-center/facto/foreign-review-options`: administrator only.
- `POST accounting-center/facto/foreign-documentary-review`: preview first,
  fresh review key, explicit confirmation and transactional database validation.
- The RPC is security-invoker and executable only by service_role, with an
  additional active administrator check. Direct authenticated writes to the new
  confirmation fields are rejected by a trigger.
- Only eligible, closed Facto type 57 sources with consistent original values
  may transition from pending/pending to validated/validated. Duplicates,
  rejected sources, existing CRM postings and changed snapshots fail closed.
- A source-evidence change invalidates its previous documentary confirmation.
- No Facto write, journal, payable, payment, bank, stock, operation-status,
  product-line, import-cost or worker changes are performed.

The dashboard's existing validated-purchase path moves the net invoice value
from the pending series into international purchases once. Costs/profit remain
unchanged. Imported merchandise is not counted again from the trade operation.

## Publication

Apply only `supabase/migrations/20261125223044_facto_foreign_documentary_review.sql`
after explicit migration authorization and a private bounded backup. Publish
accounting-center/index.ts and foreign-documentary-review.ts with a backup and
restart of only the existing functions container. Publish the exact frontend
revision through the verified Dokploy release branch, not the stale main branch.
Do not run all historical migrations or restart workers/database services.

Use the authenticated CRM screen to preview and confirm the authorized invoices.
Do not patch statuses with direct SQL. Recheck the exact invoice identities,
operation, amount and timestamps before confirming. Verify persisted links,
audit entries, validated dashboard amount, zero pending amount for the batch,
and unchanged protected financial/inventory tables afterward.

## Verification

`node --experimental-strip-types --test scripts/test-foreign-documentary-review.mjs`
covers validation, duplicate rejection, permissions, atomic rollback, concurrent
changes, unchanged operational state, zero posting and source invalidation.
`node scripts/test-foreign-documentary-review-ui.mjs` uses only synthetic data
and blocked network calls. It checks explicit selection/confirmation, preview
invalidation, uncertain results and layouts at 1280, 390 and 320 pixels.
Run the existing 88 Dashboard/Facto tests, `npm run test:accounting`, scoped lint,
frontend build and backend typechecking before publication.
