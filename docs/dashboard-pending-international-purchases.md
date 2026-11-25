# Pending international purchases

The dashboard keeps approved purchases and pending foreign invoice evidence in
separate series. Pending amounts are net CLP (including exempt amounts, excluding
tax), grouped by issue date. They never enter purchasesNet, costs, profit, stock,
payables or any posting flow. No schema change is required.

The existing accounting-center summary/bootstrap read model exposes:

- purchasesInternationalPending and purchasesInternationalPendingDocuments on
  current/monthly totals;
- pendingInternationalPurchaseDocuments with exact source-document links;
- the international-pending detail metric, independent of ledger availability.

Only pending FACTO foreign invoices with consistent native identity, closed
provider status, valid date, known currency/rate and matching source totals are
shown. Rejected, inconsistent, duplicate, voided and already-reviewed evidence
is excluded. The shared normalizer is reused; accounting approval is unchanged.

The frontend accepts older summaries without these optional fields. The
striped series is distinct from approved purchases. Selecting a month reveals
its bar on narrow screens without moving the page vertically.

## Verification

- test-dashboard-sales.mjs: accounting calculation, pending/approved isolation,
  net totals, currency, dates, identity, duplication, state and drill-down.
- test-dashboard-navigation.mjs: existing detail navigation.
- test-dashboard-ui.mjs: administrator/finance/seller access, desktop/mobile,
  annual/month filtering, selected bar visibility, source links and no writes.
- npm run test:accounting, npm run build, targeted ESLint and backend typecheck.

## Scoped publication

Publish the frontend from the verified release branch fix/historical-import-cloud
through the existing Dokploy application; autodeploy remains disabled. Backend
changes are only accounting-center/index.ts and dashboard-purchases.ts. Compare
both against the live revision before replacing them. Preserve all other
functions and restart only the existing functions container after validation.

Keep the prior frontend image and both backend files in a private scoped backup.
Recovery restores only these artifacts and verifies health and protected
routes. Never restore accounting data, run migrations, restart workers or
reactivate the retired Chrome extraction automation as part of this change.
