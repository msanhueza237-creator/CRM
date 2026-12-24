import { buildFactoFreshness } from "./facto-freshness.ts";
import { reviewStoreSales } from "./store-sales-review.ts";
import { parseBankWorkbook } from "./bank-parsers.ts";
import { checkMercadoPagoConnection, MercadoPagoConnectionError } from "./mercado-pago-connection.ts";
import { releaseReportSession } from "./mercado-pago-reports.ts";
import { readReleaseFile } from "./mercado-pago-release-file.ts";
import { compareReleaseHistory, chileDay } from "./mercado-pago-release.ts";
import { MP_RELEASE_PROFILE, planReleaseImport, buildReleaseTransactions, verifyReleaseTransactions, type ReleaseImportContext } from "./mercado-pago-import.ts";
import type { MercadoPagoReleaseReview, MercadoPagoImportResult } from "../_shared/mercado-pago-contract.ts";
import { boundedFactoFetch, startFactoSyncRuntime } from "./facto-sync-runtime.ts";
import { buildCheckPortfolio, verifiedCheckSupplement } from "./check-portfolio.ts";
import { factoCheckStatusSummary, isFactoDispatchGuide, parseFactoExcelWorkbook, type FactoExcelPreview } from "./facto-excel-parsers.ts";
import { verifyGenericUnpaidSources, assertUnpaidRowsMatch, verifiedUnpaidFormat } from "./facto-unpaid-verification.ts";
import { reportedPurchaseSources } from "./facto-reported-purchase.ts";
import {
  buildSuggestedAllocationPlan,
  rankReconciliationCandidates,
  selectVerifiedExactAllocation,
  type ReconciliationDocumentInput,
} from "./reconciliation-engine.ts";
import { buildFactoCurrentStateAdjustment } from "./facto-current-state.ts";
import {
  analyzeFactoReceivablesSnapshot,
  isVerifiedFactoReceivableBalanceSource,
} from "./facto-receivables.ts";
import { identifyPayrollEmployee, protectedPayrollClassification } from "./payroll-employees.ts";
import { buildAccountingAgentReport, hasAccountingTaskLease } from "./agent-report.ts";
import { accountingToday, dashboardSalesEvidence, dashboardSalesPeriodBridge } from "./dashboard-sales.ts";
import { dashboardSalesComparison, previousSalesCutoff } from "./dashboard-sales-comparison.ts";
import { dashboardPurchaseEvidence, dashboardDocumentTotals, dashboardPendingInternationalEvidence, dashboardPendingPurchaseTotals } from "./dashboard-purchases.ts";
import { factoHeader, factoIdentity, factoReferenceLabel, factoPostingDate, isPostableFactoDocument, assertFactoDocumentNotRejected } from "./facto-document-policy.ts";
import { readSourceDocumentSummaries } from "./source-document-read-model.ts";
import { bankPurchaseConflict, bankVatConflict } from "./bank-vat-review.ts";
import { foreignDocumentaryReviewPreview, foreignDocumentaryReviewKey } from "./foreign-documentary-review.ts";
import { normalizeFactoDocument } from "./facto-document-normalization.ts";
import { confirmedCostSourceIds, assertExistingFactoCost, originalCostRelatedNotes } from "./facto-cost-evidence.ts";
import { previewFactoCostReturn, costReturnKey } from "./facto-cost-return.ts";
import type { FactoCostReturnPreview } from "../_shared/facto-cost-return-contract.ts";
import { factoPostingPreview, assertUnpostedFactoSource, assertFactoPostingSaved } from "./facto-posting-preview.ts";
import { creditNoteCostReview, creditNoteCostPeriod, cancelledSalesCostExclusions } from "./credit-note-costs.ts";
import { canonicalReview, managementDraft, managementSourceSnapshot, latestManagementReviews, validateManagementInput, sourceHasCostMovement, managementReadModel, applyManagementNoteReviews, managementScenario } from "./management-costs.ts";
import { customerProfitability } from "./customer-profitability.ts";
import { customerTaxId, hasCustomerTaxId } from "../_shared/invoice-customers.ts";
import { readStatementClosings, statementClosingBalance, validatedBankBalance } from "./bank-statement-balance.ts";
import { assertReceiptScope, buildReceivablesControl, receiptReview } from "./receivables-control.ts";

type JsonRecord = Record<string, unknown>;
type AppRole = "administrador" | "finanzas" | "vendedor" | "visualizador";
type Profile = { id: string; role: AppRole; active: boolean; full_name: string };
type RestClient = { url: string; anonKey: string; serviceRoleKey: string; bounded?: boolean; signal?: AbortSignal; factoLease?: { runId: string; token: string } };

const rolePermissions: Record<AppRole, Set<string>> = {
  administrador: new Set(["view","import","reconcile","entry","post","close","config","profitability","audit"]),
  finanzas: new Set(["view","import","reconcile","entry","post","profitability","audit"]),
  vendedor: new Set(),
  visualizador: new Set(),
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(request) });
  const requestId = request.headers.get("x-request-id")?.slice(0, 100) || crypto.randomUUID();
  try {
    const rest = getRestClient();
    const route = routeFrom(request.url);
    if (route === "health") return json({ ok: true, service: "accounting-center", factoImportVersion: "reported_balances_v2", mercadoPagoReportsVersion: "release_import_v1", bankStatementVersion: "verified_closing_v2", requestId }, 200, request);

    if (route === "internal/agent-report" && request.method === "POST") {
      return json(await accountingAgentReport(request, rest), 200, request);
    }

    const user = await authenticate(request, rest);
    const profile = await getProfile(rest, user.id);
    if (!profile?.active) throw new HttpError(403, "Tu usuario no está activo en el CRM.");

    if (route === "mercado-pago/store-sales" && request.method === "GET") {
      requirePermission(profile, "config");
      const entityId = requiredUuid(new URL(request.url).searchParams.get("entityId"));
      const store = Deno.env.get("TIENDANUBE_STORE_ID")?.trim() ?? "";
      if (entityId !== Deno.env.get("MERCADOPAGO_ENTITY_ID")?.trim() || !/^\d+$/.test(store)) {
        throw new HttpError(403, "Tienda no configurada para esta empresa.");
      }
      const [entity] = await selectRows(rest, `accounting_entities?select=tax_id&id=eq.${entityId}&active=eq.true&limit=1`);
      if (!entity || !hasCustomerTaxId(entity.tax_id)) throw new HttpError(409, "Empresa contable no verificable.");
      const connections = await selectRows(rest, "integration_connections?select=provider,last_success_at&provider=in.(facto,tiendanube)&enabled=eq.true&status=eq.connected");
      const ordersAt = connections.find(c => c.provider === "tiendanube")?.last_success_at;
      const factoAt = connections.find(c => c.provider === "facto")?.last_success_at;
      if (!ordersAt || !factoAt) throw new HttpError(409, "Comprueba la sincronización de Tiendanube y Facto.");
      try {
        const today = accountingToday();
        const orders = await selectAllRows(rest, "integration_records?select=number:payload->>number,paid:payload->>paid_at,created:payload->>created_at,gatewayId:payload->>gateway_id,payment:payload->>payment_status,status:payload->>status,cancelled:payload->>cancelled_at,shipping:payload->>shipping_status,rut:payload->>contact_identification,total:payload->>total,currency:payload->>currency"
          + `&provider=eq.tiendanube&resource=eq.orders&payload->>store_id=eq.${store}&payload->>payment_status=eq.paid&order=id.asc`, 500);
        const docs = await selectAllRows(rest, "accounting_source_documents?select=source_type,document_type,issued_on,folio,currency,total_clp,status,data_quality,counterpart_tax_id,issuer:raw_payload->>issuer_tax_id_code,issued:raw_payload->>received_issued_flag,approval:raw_payload->>taxbureau_validation_status,dte:raw_payload->>document_type_taxbureau,refs:raw_payload->references"
          + `&entity_id=eq.${entityId}&source_type=eq.FACTO&document_type=in.(sales_invoice,sales_receipt,sales_exempt_invoice,sales_exempt_receipt,sales_credit_note)&order=id.asc`, 500);
        const entries = await selectAllRows(rest, `accounting_journal_entries?select=reference,status,idempotency_key&entity_id=eq.${entityId}&status=eq.posted&reference=like.TN%20*&idempotency_key=like.bank-reconciliation:*&order=id.asc`, 500);
        if (!orders.length || !docs.length) throw new Error("Fuentes incompletas");
        const rows = reviewStoreSales(orders, docs, String(entity.tax_id), today, entries);
        const response = json({ today, ordersAt, factoAt, rows }, 200, request);
        response.headers.set("Cache-Control", "no-store");
        return response;
      } catch {
        throw new HttpError(502, "No se pudo verificar el cruce completo de Tiendanube y Facto.");
      }
    }

    if (route === "mercado-pago/connection" && request.method === "GET") {
      requirePermission(profile, "config");
      const entityId = requiredUuid(new URL(request.url).searchParams.get("entityId"));
      const entities = await selectRows(rest, `accounting_entities?select=id&id=eq.${entityId}&active=eq.true&limit=1`);
      if (!entities.length) throw new HttpError(404, "Empresa contable no encontrada.");
      try {
        const result = await checkMercadoPagoConnection(entityId, {
          accessToken: Deno.env.get("MERCADOPAGO_ACCESS_TOKEN"),
          userId: Deno.env.get("MERCADOPAGO_USER_ID"),
          entityId: Deno.env.get("MERCADOPAGO_ENTITY_ID"),
        });
        const response = json(result, 200, request);
        response.headers.set("Cache-Control", "no-store");
        return response;
      } catch (error) {
        if (error instanceof MercadoPagoConnectionError) throw new HttpError(error.status, error.message);
        throw new HttpError(502, "No se pudo verificar la conexion de Mercado Pago.");
      }
    }

    if (route === "facto/foreign-review-options" && request.method === "GET") {
      if (profile.role !== "administrador") throw new HttpError(403, "Solo administracion puede validar y vincular estas facturas.");
      return json({ operations: await selectAllRows(rest,
        "import_shipments?select=id,reference,title,status,updated_at&status=neq.cancelled&order=created_at.desc,id.asc") }, 200, request);
    }
    if ((route === "mercado-pago/reports" && request.method === "GET")
      || (["mercado-pago/reports/review", "mercado-pago/reports/apply"].includes(route) && request.method === "POST")) {
      requirePermission(profile, "config");
      const payload: JsonRecord = request.method === "POST" ? await readJson(request) : { entityId: new URL(request.url).searchParams.get("entityId") };
      const entityId = requiredUuid(payload.entityId);
      if (!(await selectRows(rest, `accounting_entities?select=id&id=eq.${entityId}&active=eq.true&limit=1`)).length) throw new HttpError(404, "Empresa contable no encontrada.");
      try {
        const session = await releaseReportSession(entityId, {
          accessToken: Deno.env.get("MERCADOPAGO_ACCESS_TOKEN"), userId: Deno.env.get("MERCADOPAGO_USER_ID"), entityId: Deno.env.get("MERCADOPAGO_ENTITY_ID"),
        });
        let result: unknown = request.method === "GET" ? { reports: await session.list(), checkedAt: new Date().toISOString(), includesWithdrawals: true }
          : await reviewMercadoPagoRelease(rest, profile, entityId, await session.download(requiredText(payload.reportId, 30)));
        if (route === "mercado-pago/reports/apply") {
          requirePermission(profile, "import");
          result = await applyMercadoPagoRelease(rest, profile, entityId, result as MercadoPagoReleaseReview, payload);
        }
        const response = json(result, 200, request); response.headers.set("Cache-Control", "no-store"); return response;
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (error instanceof MercadoPagoConnectionError) throw new HttpError(error.status, error.message);
        throw new HttpError(502, route.endsWith("/apply") ? "No se pudo verificar el resultado de la importacion. Revisa el reporte antes de repetir; no se ejecutaron conciliaciones automaticas." : "No se pudo completar la revision de Mercado Pago. No se aplicaron movimientos.");
      }
    }
    if (route === "facto/foreign-documentary-review" && request.method === "POST") {
      if (profile.role !== "administrador") throw new HttpError(403, "Solo administracion puede validar y vincular estas facturas.");
      return json(await reviewForeignDocuments(rest, profile, requestId, await readJson(request)), 200, request);
    }

    if (route === "bootstrap" && request.method === "GET") {
      requirePermission(profile, "view");
      return json(await bootstrap(rest, profile), 200, request);
    }
    if (route === "summary" && request.method === "GET") {
      requirePermission(profile, "view");
      return json(await bootstrap(rest, profile, true), 200, request);
    }
    if (route === "receivables/control" && request.method === "GET") {
      requirePermission(profile, "view");
      const entityId = requiredUuid(new URL(request.url).searchParams.get("entityId"));
      const response = json(await readReceivablesControl(rest, entityId), 200, request);
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
    if (route === "customer-profitability" && request.method === "GET") {
      requirePermission(profile, "profitability");
      return json(await readCustomerProfitability(rest, new URL(request.url)), 200, request);
    }
    if (route === "loans" && request.method === "GET") {
      requirePermission(profile, "view");
      const entityId = requiredUuid(new URL(request.url).searchParams.get("entityId"));
      return json({ loans: await selectAllRows(rest, `accounting_loans?select=*,accounting_loan_movements(*,accounting_journal_entries(status,entry_date,entry_number))&entity_id=eq.${entityId}&order=received_on.desc,id.asc`) }, 200, request);
    }
    if (route === "loans/save" && request.method === "POST") {
      requirePermission(profile, "entry");
      return json({ id: await rpc(rest, "accounting_save_loan", { p_payload: await readJson(request), p_actor_id: profile.id }) }, 200, request);
    }
    if (["loans/preview", "loans/post"].includes(route) && request.method === "POST") {
      requirePermission(profile, "post");
      const input = await readJson(request);
      return json(await rpc(rest, "accounting_loan_action", {
        p_loan_id: requiredUuid(input.loanId), p_kind: requiredText(input.kind, 20),
        p_transaction_id: requiredUuid(input.transactionId), p_actor_id: profile.id, p_confirm: route === "loans/post",
      }), 200, request);
    }
    if (route === "facto/sync" && request.method === "POST") {
      requirePermission(profile, "import");
      return json(await syncFacto(rest, profile, requestId, await readJson(request)), 200, request);
    }
    if (route === "facto-receivables/preview" && request.method === "POST") {
      requirePermission(profile, "import");
      return json(await requestFactoReceivablesPreview(rest, profile, requestId, await readJson(request)), 202, request);
    }
    if (route.startsWith("facto-receivables/runs/") && request.method === "GET") {
      requirePermission(profile, "view");
      return json(await getFactoReceivablesSyncRun(rest, route.split("/").at(-1) || ""), 200, request);
    }
    if (route === "facto-receivables/apply" && request.method === "POST") {
      requirePermission(profile, "import");
      return json(await applyFactoReceivablesPreview(rest, profile, requestId, await readJson(request)), 200, request);
    }
    if (route === "facto/cost-entry" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await postFactoCostEntry(rest, profile, requestId, await readJson(request)), 200, request);
    }
    if (route === "management-cost-reviews" && ["GET", "POST"].includes(request.method)) {
      requirePermission(profile, request.method === "GET" ? "view" : "post");
      const payload = request.method === "GET" ? { entityId: new URL(request.url).searchParams.get("entityId"), sourceId: new URL(request.url).searchParams.get("sourceId") } : await readJson(request);
      return json(await reviewManagementCosts(rest, profile, requestId, payload, request.method === "GET"), 200, request);
    }
    if (route === "facto/cost-return-review" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await reviewFactoCostReturn(rest, profile, requestId, await readJson(request)), 200, request);
    }
    if (route === "facto-excel/preview" && request.method === "POST") {
      requirePermission(profile, "import");
      return json(await previewFactoExcel(rest, profile, await readJson(request)), 201, request);
    }
    if (route === "facto-excel/confirm" && request.method === "POST") {
      requirePermission(profile, "import");
      return json(await confirmFactoExcel(rest, profile, requestId, await readJson(request)), 200, request);
    }
    if (route.startsWith("facto-excel/previews/") && request.method === "GET") {
      requirePermission(profile, "import");
      return json(await getFactoExcelPreview(rest, route.split("/").at(-1) || ""), 200, request);
    }
    if (route === "foreign-trade/sync" && request.method === "POST") {
      requirePermission(profile, "import");
      return json(await syncForeignTrade(rest, profile, requestId), 200, request);
    }
    if (route === "accounts/create" && request.method === "POST") {
      requirePermission(profile, "config");
      return json(await createAccount(rest, profile, await readJson(request), requestId), 201, request);
    }
    if (route === "imports/preview" && request.method === "POST") {
      requirePermission(profile, "import");
      return json(await previewImport(rest, profile, await readJson(request)), 201, request);
    }
    if (route === "imports/confirm" && request.method === "POST") {
      requirePermission(profile, "import");
      return json(await confirmImport(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "bank-balances/confirm" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await confirmBankBalance(rest, profile, await readJson(request)), 200, request);
    }
    if ((route === "checks/review" || route === "checks/review-group") && request.method === "POST") {
      requirePermission(profile, "post");
      requirePermission(profile, "reconcile");
      if (profile.role !== "administrador" || !profile.active || !profile.id)
        throw new HttpError(403, "Solo administración puede contabilizar cheques.");
      const input = await readJson(request);
      const result = route === "checks/review-group"
        ? await reviewDepositGroup(rest, profile, input)
        : await reviewFactoCheck(rest, profile, input);
      const response = json(result, 200, request);
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
    if (route === "reconciliation/reviewed-batch" && request.method === "POST") {
      requirePermission(profile, "post");
      requirePermission(profile, "reconcile");
      if (profile.role !== "administrador" || !profile.active || !profile.id)
        throw new HttpError(403, "Solo administración puede revisar este lote.");
      const result = await reviewedReceipts(rest, profile, await readJson(request));
      const response = json(result, 200, request);
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
    if (route === "reconciliation/receipt-review" && request.method === "POST") {
      requirePermission(profile, "post");
      requirePermission(profile, "reconcile");
      return json(await reviewConfirmedReceipt(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "reconciliation/propose" && request.method === "POST") {
      requirePermission(profile, "reconcile");
      return json(await proposeReconciliation(rest, await readJson(request)), 200, request);
    }
    if (route === "reconciliation/confirm" && request.method === "POST") {
      requirePermission(profile, "reconcile");
      return json(await confirmReconciliation(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "reconciliation/payroll" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await classifyPayrollTransaction(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "reconciliation/exact-preview" && request.method === "POST") {
      requirePermission(profile, "reconcile");
      return json(await previewExactReconciliations(rest, await readJson(request)), 200, request);
    }
    if (route === "reconciliation/exact-confirm" && request.method === "POST") {
      requirePermission(profile, "reconcile");
      return json(await confirmExactReconciliations(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "reconciliation/exact-run" && request.method === "POST") {
      requirePermission(profile, "reconcile");
      return json(await runExactReconciliations(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "checks/create" && request.method === "POST") {
      requirePermission(profile, "entry");
      return json(await createCheck(rest, profile, await readJson(request)), 201, request);
    }
    if (route === "entries/create" && request.method === "POST") {
      requirePermission(profile, "entry");
      const payload = await readJson(request);
      return json({ id: await rpc(rest, "accounting_create_journal_entry", {
        p_payload: payload,
        p_actor_id: profile.id,
      }) }, 201, request);
    }
    if (route === "entries/post" && request.method === "POST") {
      requirePermission(profile, "post");
      const payload = await readJson(request);
      const entryId = requiredUuid(payload.entryId);
      const conflict = await bankVatConflict(path => selectRows(rest, path), entryId);
      if (conflict) throw new HttpError(409, conflict);
      return json({ id: await rpc(rest, "accounting_post_journal_entry", { p_entry_id: entryId }) }, 200, request);
    }
    if (route === "entries/reverse" && request.method === "POST") {
      requirePermission(profile, "post");
      const payload = await readJson(request);
      return json({ id: await rpc(rest, "accounting_reverse_journal_entry", {
        p_entry_id: requiredUuid(payload.entryId),
        p_reversal_date: requiredDate(payload.date),
        p_reason: requiredText(payload.reason, 500),
      }) }, 200, request);
    }
    if (route === "periods/close" && request.method === "POST") {
      requirePermission(profile, "close");
      const payload = await readJson(request);
      return json({ id: await rpc(rest, "accounting_close_period", {
        p_period_id: requiredUuid(payload.periodId), p_note: optionalText(payload.note, 500) || null,
      }) }, 200, request);
    }
    if (route === "controls/refresh" && request.method === "POST") {
      requirePermission(profile, "view");
      const payload = await readJson(request);
      return json({ count: await rpc(rest, "accounting_refresh_controls", { p_entity_id: requiredUuid(payload.entityId) }) }, 200, request);
    }
    if (route === "ledger/coverage" && request.method === "POST") {
      requirePermission(profile, "view");
      return json(await accountingLedgerCoverage(rest, await readJson(request)), 200, request);
    }
    if (route === "ledger/prepare" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await prepareAccountingLedger(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "ledger/facto-document-review" && request.method === "POST") {
      requirePermission(profile, "post");
      const payload = await readJson(request);
      // A separate route makes preview fail closed against an older backend.
      if (payload.preview !== true && (typeof payload.reviewKey !== "string" || payload.confirmed !== true))
        throw new HttpError(400, "Solicita una previsualizacion o confirma expresamente el documento revisado.");
      return json(await centralizeFactoDocuments(rest, profile, payload), 200, request);
    }
    if (route === "ledger/facto-documents" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await centralizeFactoDocuments(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "ledger/payroll-accruals" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await accruePayroll(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "ledger/verified-classifications" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await postVerifiedBankClassifications(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "ledger/facto-check-settlements" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await settleFactoChecks(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "ledger/facto-current-state" && request.method === "POST") {
      requirePermission(profile, "post");
      return json(await applyFactoCurrentState(rest, profile, await readJson(request)), 200, request);
    }
    if (route === "reports" && request.method === "GET") {
      requirePermission(profile, "view");
      return json(await report(rest, new URL(request.url)), 200, request);
    }
    throw new HttpError(404, "Ruta no encontrada.");
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Error inesperado.";
    console.error("[accounting-center] request failed", { requestId, status, message });
    return json({ error: message, requestId }, status, request);
  }
});

async function accountingAgentReport(request: Request, rest: RestClient) {
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (token !== rest.serviceRoleKey) throw new HttpError(403, "Ruta interna del ejecutor de agentes.");
  const input = await readJson(request);
  const taskId = String(input.task_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) throw new HttpError(400, "Tarea invalida.");
  const task = (await selectRows(rest, `business_agent_tasks?select=*&id=eq.${taskId}&limit=1`))[0];
  if (!task || !hasAccountingTaskLease(task, input, Date.now())) {
    throw new HttpError(409, "La tarea no tiene un lease vigente para este analisis.");
  }
  // A null requester is a trusted scheduled task, never an identity supplied in the request.
  const profile = task.requested_by
    ? await getProfile(rest, String(task.requested_by))
    : { id: "", role: "administrador" as AppRole, active: true, full_name: "Programacion interna" };
  if (!profile?.active) throw new HttpError(403, "El solicitante ya no esta activo.");
  requirePermission(profile, "view");
  const data = await bootstrap(rest, profile, true, true);
  return buildAccountingAgentReport(task.agent_type === "collections" ? "collections" : "finance", data, new Date().toISOString());
}

async function bootstrap(rest: RestClient, profile: Profile, summaryOnly = false, forAgent = false) {
  const detail = (path: string) => summaryOnly ? Promise.resolve([]) : selectRows(rest, path);
  const entities = await selectRows(rest, "accounting_entities?select=*&active=eq.true&order=created_at.asc&limit=10");
  const entity = entities[0];
  if (summaryOnly && entities.length !== 1) throw new HttpError(409, "Selecciona una empresa contable antes de consultar el resumen.");
  if (!entity) throw new HttpError(409, "Falta aplicar la migración accounting_center.sql.");
  const entityId = String(entity.id);
  const [accounts, periods, bankAccounts, bankTransactions, bankBalanceSnapshots, sources, entries, receivables, payables, checks, paymentEvents, controls, batches, factoSyncRuns, factoReceivableSyncRuns, factoConnectionRows, factoIntegrationRows, successfulFactoRuns] = await Promise.all([
    selectRows(rest, `accounting_accounts?select=*&entity_id=eq.${entityId}&order=code.asc`),
    detail(`accounting_periods?select=*&entity_id=eq.${entityId}&order=starts_on.desc&limit=48`),
    selectRows(rest, `accounting_bank_accounts?select=*&entity_id=eq.${entityId}&order=institution.asc`),
    summaryOnly ? Promise.resolve([]) : selectAllRows(rest, `accounting_bank_transactions?select=*&entity_id=eq.${entityId}&order=transaction_date.desc,id.asc`),
    selectRows(rest, `accounting_bank_balance_snapshots?select=*&entity_id=eq.${entityId}&status=eq.verified&order=as_of_date.desc,created_at.desc&limit=100`),
    readSourceDocumentSummaries(path => selectRows(rest, path), entityId),
    detail(`accounting_journal_entries?select=*&entity_id=eq.${entityId}&order=entry_date.desc,entry_number.desc&limit=250`),
    selectAllRows(rest, `accounting_receivables?select=*&entity_id=eq.${entityId}&order=id.asc`),
    summaryOnly ? Promise.resolve([]) : selectAllRows(rest, `accounting_payables?select=*&entity_id=eq.${entityId}&order=due_on.asc.nullslast,id.asc`),
    selectAllRows(rest, `accounting_checks?select=*${summaryOnly ? "" : ",receipts:accounting_receivable_allocations(amount_clp,status,allocated_on,entry:accounting_journal_entries(entry_number,status))"}&entity_id=eq.${entityId}&order=due_on.asc.nullslast,id.asc`),
    detail(`accounting_payment_events?select=*&entity_id=eq.${entityId}&order=event_date.desc,event_time.desc.nullslast&limit=2000`),
    detail(`accounting_control_findings?select=*&entity_id=eq.${entityId}&status=eq.open&order=severity.asc,detected_at.desc&limit=250`),
    detail(`accounting_import_batches?select=*&entity_id=eq.${entityId}&order=created_at.desc&limit=100`),
    selectRows(rest, `accounting_facto_sync_runs?select=*&entity_id=eq.${entityId}&order=created_at.desc&limit=24`),
    detail(`integration_sync_runs?select=*&entity_id=eq.${entityId}&provider=eq.facto&resource=eq.receivables&order=created_at.desc&limit=12`),
    selectRows(rest, "integration_connections?select=provider,status,last_success_at&provider=eq.facto&limit=1"),
    selectRows(rest, "integration_records?select=id,payload,updated_at&provider=eq.facto&resource=eq.financial_snapshots&order=updated_at.desc&limit=1"),
    selectRows(rest, `accounting_facto_sync_runs?select=status,created_at,completed_at&entity_id=eq.${entityId}&status=eq.completed&completed_at=not.is.null&order=completed_at.desc&limit=1`),
  ]);
  const asOf = accountingToday();
  const checkBatches = await selectRows(rest, `accounting_import_batches?select=id,file_name,created_at,status,row_count,error_count&entity_id=eq.${entityId}&source_type=eq.CHECKS&import_profile=eq.facto_checks_banco_estado&status=in.(imported,partial)&order=created_at.desc,id.desc&limit=1`);
  const checkBatch = checkBatches[0] || null;
  const checkImportRows = checkBatch
    ? await selectAllRows(rest, `accounting_import_rows?select=id,status,validation_errors,normalized_data&batch_id=eq.${checkBatch.id}&order=row_number.asc,id.asc`)
    : [];
  const checkPortfolio = buildCheckPortfolio(checkBatch, checkImportRows, checks);
  const [rawSummary, dashboard] = await Promise.all([
    rpc(rest, "accounting_dashboard_summary", { p_entity_id: entityId, p_as_of: asOf }),
    buildDashboardAnalytics(rest, entityId, asOf, sources, accounts, !summaryOnly),
  ]);
  const bankReality = await buildBankReality(rest, entityId, bankAccounts, bankTransactions, bankBalanceSnapshots);
  const collections = asObject(asObject(factoIntegrationRows[0]?.payload).collections);
  const latestCollectionBatch = await latestAppliedReceivablesBatch(rest, entityId);
  const latestFactoCollections = analyzeFactoReceivablesSnapshot(isFactoSnapshotCurrent(collections, latestCollectionBatch) ? collections : {});
  const integrationUpdatedAt = dateTimeValue(factoIntegrationRows[0]?.updated_at);
  const rowsStampedByLatestSnapshot = integrationUpdatedAt
    ? receivables.filter((row) => dateTimeValue(row.reported_at) === integrationUpdatedAt).length
    : 0;
  const invalidPartialSnapshotClosure = latestFactoCollections.detailsVerified
    && !latestFactoCollections.portfolioComplete
    && rowsStampedByLatestSnapshot > latestFactoCollections.details.length;
  const summary = {
    ...asObject(rawSummary),
    checks_portfolio: checkPortfolio.batchId ? checkPortfolio.amountClp : asObject(rawSummary).checks_portfolio,
    checks_portfolio_basis: checkPortfolio.verified ? "facto_applied_report" : checkPortfolio.batchId ? "requires_review" : "crm_records",
    bank_clp: bankReality.availableClp,
    bank_usd_clp: bankReality.availableUsdClp,
    bank_balance_basis: bankReality.basis,
    receivables_data_quality: invalidPartialSnapshotClosure
      ? "invalid_partial_snapshot"
      : latestFactoCollections.authoritative ? "verified_full_snapshot" : "operational",
    receivables_suppressed: invalidPartialSnapshotClosure,
    receivables_snapshot_rows: rowsStampedByLatestSnapshot,
    ...(latestFactoCollections.authoritative ? {
      receivables: latestFactoCollections.amountClp,
      receivables_overdue: latestFactoCollections.overdueClp,
    } : {}),
  };
  const factoFreshness = buildFactoFreshness(
    String(factoConnectionRows[0]?.status || "unknown"), integrationUpdatedAt,
    factoSyncRuns[0], successfulFactoRuns[0],
  );
  if (summaryOnly) return {
    entity: { id: entity.id, name: entity.name }, summary, dashboard, bankReality, factoFreshness, checkPortfolio,
    ...(forAgent ? { receivables, sources, factoReceivables: latestFactoCollections } : {}),
  };
  const documentEntries = await selectAllRows(rest, `accounting_journal_entries?select=id,source_document_id,idempotency_key,status&entity_id=eq.${entity.id}&status=in.(posted,reversed)&idempotency_key=like.facto-document:*&order=id.asc`);
  const entryBySource = new Map(documentEntries.map(entry => [String(entry.source_document_id), entry]));
  for (const source of sources) {
    const entry = entryBySource.get(String(source.id));
    source.journal_entry_id = entry?.status === "posted" ? entry.id : null;
    source.reference_label = factoReferenceLabel(asObject(source.raw_payload));
  }
  return {
    entity, accounts, periods, bankAccounts, bankTransactions, bankBalanceSnapshots, bankReality, sources, entries,
    receivables, payables, checks, checkPortfolio, paymentEvents, controls, batches, factoSyncRuns, factoReceivableSyncRuns, summary, dashboard, factoFreshness,
    factoReceivables: latestFactoCollections,
    profile: { role: profile.role, permissions: [...rolePermissions[profile.role]] },
  };
}

async function buildBankReality(
  rest: RestClient,
  entityId: string,
  bankAccounts: JsonRecord[],
  recentTransactions: JsonRecord[],
  snapshots: JsonRecord[],
) {
  const ledgerAccountIds = [...new Set(bankAccounts.map((account) => String(account.ledger_account_id || "")).filter(Boolean))];
  const [ledgerLines, allStatementRows] = await Promise.all([
    ledgerAccountIds.length
      ? selectAllRows(rest, `accounting_journal_lines?select=account_id,debit_clp,credit_clp,accounting_journal_entries!inner(entity_id,status)&account_id=in.(${ledgerAccountIds.join(",")})&accounting_journal_entries.entity_id=eq.${entityId}&accounting_journal_entries.status=in.(posted,reversed)&order=id.asc`)
      : Promise.resolve([]),
    selectAllRows(rest, `accounting_bank_transactions?select=id,bank_account_id,import_batch_id,transaction_date,balance,currency,exchange_rate,created_at,metadata&entity_id=eq.${entityId}&balance=not.is.null&reconciliation_status=neq.ignored&order=transaction_date.desc,created_at.desc`),
  ]);
  const ledgerBalances = new Map<string, number>();
  for (const line of ledgerLines) {
    const accountId = String(line.account_id || "");
    ledgerBalances.set(accountId, (ledgerBalances.get(accountId) || 0) + numeric(line.debit_clp) - numeric(line.credit_clp));
  }
  const statementBatches = await selectAllRows(rest, `accounting_import_batches?select=id,file_name,storage_path,row_count,created_at,summary&entity_id=eq.${entityId}&source_type=in.(BANCO_ESTADO,SCOTIABANK,MERCADO_PAGO)&status=eq.imported&error_count=eq.0&order=created_at.desc,id.desc`);
  const statementEvidence = await readStatementClosings(query => selectAllRows(rest, query), statementBatches, allStatementRows.length ? allStatementRows : recentTransactions);
  const transactionRows: JsonRecord[] = [
    ...(allStatementRows.length ? allStatementRows : recentTransactions).filter(row => !statementEvidence.excludedBatches.has(String(row.import_batch_id))),
    ...statementEvidence.closingRows,
  ];
  const batchIds = [...new Set(transactionRows.map((row) => String(row.import_batch_id || "")).filter(Boolean))];
  const batches = batchIds.length
    ? await selectAllRows(rest, `accounting_import_batches?select=id,file_name,storage_path&id=in.(${batchIds.join(",")})`)
    : [];
  const batchMap = new Map(batches.map((batch) => [String(batch.id), batch]));
  for (const batch of statementBatches) batchMap.set(String(batch.id), batch);
  const groups = new Map<string, JsonRecord[]>();
  for (const account of bankAccounts.filter((row) => row.active !== false)) {
    const key = `${String(account.institution || "")}|${String(account.currency || "CLP")}|${String(account.ledger_account_id || "")}`;
    groups.set(key, [...(groups.get(key) || []), account]);
  }
  const rows = [...groups.values()].map((accounts) => {
    const accountIds = new Set(accounts.map((account) => String(account.id)));
    const ledgerAccountId = String(accounts[0]?.ledger_account_id || "");
    const currency = String(accounts[0]?.currency || "CLP");
    const statement = transactionRows
      .filter((row) => accountIds.has(String(row.bank_account_id)))
      .sort((left, right) => bankRealitySequence(right).localeCompare(bankRealitySequence(left)))[0] || null;
    const snapshot = snapshots
      .filter((row) => accountIds.has(String(row.bank_account_id)))
      .sort((left, right) => `${right.as_of_date}|${right.updated_at || right.created_at}`.localeCompare(`${left.as_of_date}|${left.updated_at || left.created_at}`))[0] || null;
    const statementDate = String(statement?.transaction_date || "");
    const snapshotDate = String(snapshot?.as_of_date || "");
    const useSnapshot = Boolean(snapshot && (!statementDate || snapshotDate > statementDate || (snapshotDate === statementDate && String(snapshot.updated_at || snapshot.created_at || "") > String(statement?.created_at || ""))));
    const ledgerBalanceClp = Math.round((ledgerBalances.get(ledgerAccountId) || 0) * 10000) / 10000;
    const statementRate = Math.max(numeric(statement?.exchange_rate), 1);
    const statementBalance = statement ? numeric(statement.balance) : null;
    const statementBalanceClp = statementBalance === null ? null : Math.round(statementBalance * statementRate * 10000) / 10000;
    const verifiedBalance = useSnapshot ? numeric(snapshot.balance) : statementBalance;
    const verifiedBalanceClp = useSnapshot ? numeric(snapshot.balance_clp) : statementBalanceClp;
    const basis = useSnapshot ? "verified" : statement ? "statement" : "ledger";
    const controlBalanceClp = verifiedBalanceClp === null ? ledgerBalanceClp : verifiedBalanceClp;
    const preferredAccount = accounts.find((account) => snapshot && String(account.id) === String(snapshot.bank_account_id))
      || accounts.find((account) => !normalizeText(account.account_number_masked).includes("pendiente"))
      || accounts[0];
    const sourceBatch = statement ? batchMap.get(String(statement.import_batch_id || "")) : null;
    return {
      key: `${String(preferredAccount.institution)}-${currency}-${ledgerAccountId}`,
      bankAccountId: String(preferredAccount.id),
      ledgerAccountId,
      institution: String(preferredAccount.institution || "Banco"),
      accountName: String(preferredAccount.account_name || "Cuenta bancaria"),
      accountNumberMasked: String(preferredAccount.account_number_masked || ""),
      currency,
      exchangeRate: useSnapshot ? numeric(snapshot.exchange_rate) : statement ? statementRate : null,
      balanceWarning: accounts.map(account => statementEvidence.warnings[String(account.id)]).filter(Boolean).join(" ") || null,
      ledgerBalanceClp,
      statementBalance,
      statementBalanceClp,
      statementDate: statementDate || null,
      statementFileName: sourceBatch ? String(sourceBatch.file_name || "") : null,
      statementStoragePath: sourceBatch ? String(sourceBatch.storage_path || "") : null,
      verifiedBalance,
      verifiedBalanceClp: controlBalanceClp,
      verifiedAt: useSnapshot ? snapshotDate : statementDate || null,
      verifiedSource: useSnapshot ? String(snapshot.source_reference || snapshot.source_type || "Saldo verificado") : sourceBatch ? String(sourceBatch.file_name || "Cartola") : "Libro Mayor",
      basis,
      differenceClp: Math.round((controlBalanceClp - ledgerBalanceClp) * 10000) / 10000,
      notes: useSnapshot ? String(snapshot.notes || "") : "",
    };
  }).sort((left, right) => `${left.institution}|${left.currency}`.localeCompare(`${right.institution}|${right.currency}`));
  return {
    asOf: rows.map((row) => row.verifiedAt).filter(Boolean).sort().at(-1) || null,
    basis: rows.some((row) => row.basis === "verified") ? "verified_control" : rows.some((row) => row.basis === "statement") ? "statements" : "ledger",
    availableClp: Math.round(rows.filter((row) => row.currency === "CLP").reduce((sum, row) => sum + row.verifiedBalanceClp, 0) * 10000) / 10000,
    availableUsdClp: Math.round(rows.filter((row) => row.currency !== "CLP").reduce((sum, row) => sum + row.verifiedBalanceClp, 0) * 10000) / 10000,
    ledgerClp: Math.round(rows.filter((row) => row.currency === "CLP").reduce((sum, row) => sum + row.ledgerBalanceClp, 0) * 10000) / 10000,
    varianceClp: Math.round(rows.filter((row) => row.currency === "CLP").reduce((sum, row) => sum + row.differenceClp, 0) * 10000) / 10000,
    accounts: rows,
  };
}

function bankRealitySequence(row: JsonRecord) {
  const metadata = asObject(row.metadata);
  return `${String(row.transaction_date || "")}|${String(row.created_at || "")}|${String(Math.trunc(numeric(metadata.source_row))).padStart(10, "0")}|${String(row.id || "")}`;
}

async function confirmBankBalance(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const bankAccountId = requiredUuid(payload.bankAccountId);
  const asOfDate = requiredDate(payload.asOfDate);
  if (asOfDate > accountingToday()) throw new HttpError(400, "La fecha del saldo no puede ser futura.");
  const account = (await selectRows(rest, `accounting_bank_accounts?select=*&entity_id=eq.${entityId}&id=eq.${bankAccountId}&active=eq.true&limit=1`))[0];
  if (!account) throw new HttpError(404, "La cuenta bancaria no existe o está inactiva.");
  const currency = String(account.currency || "CLP").toUpperCase();
  let amounts: ReturnType<typeof validatedBankBalance>;
  try { amounts = validatedBankBalance(payload.balance, currency, payload.exchangeRate); }
  catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Saldo o tipo de cambio invalido."); }
  const { balance, exchangeRate, balanceClp } = amounts;
  const sourceReference = optionalText(payload.sourceReference, 180) || "Saldo confirmado por Finanzas";
  const snapshot = (await upsertRows(rest, "accounting_bank_balance_snapshots", [{
    entity_id: entityId,
    bank_account_id: bankAccountId,
    as_of_date: asOfDate,
    balance,
    currency,
    exchange_rate: exchangeRate,
    balance_clp: balanceClp,
    source_type: "MANUAL",
    source_reference: sourceReference,
    status: "verified",
    notes: optionalText(payload.notes, 500) || null,
    created_by: profile.id,
    updated_at: new Date().toISOString(),
  }], "bank_account_id,as_of_date,source_reference"))[0];
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: "bank.balance_verified",
    entity_type: "bank_account",
    entity_id_text: bankAccountId,
    reason: optionalText(payload.notes, 500) || "Saldo de tesorería confirmado para control contra Libro Mayor.",
    new_value: { snapshot_id: snapshot.id, as_of_date: asOfDate, balance, currency, exchange_rate: exchangeRate, source_reference: sourceReference },
  }]);
  return { snapshot };
}

type DashboardResultTotals = {
  sales: number;
  costs: number;
  expenses: number;
  otherResults: number;
  grossProfit: number;
  operatingProfit: number;
  grossMargin: number | null;
  operatingMargin: number | null;
};

type DashboardExpenseBreakdown = {
  salaries: number;
  pensionContributions: number;
  employerContributions: number;
  laborTotal: number;
  legalFees: number;
  otherOperatingExpenses: number;
  total: number;
};

const dashboardMonthLabels = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

function dashboardIncomeTotals(rawRows: unknown): DashboardResultTotals {
  const totals = { sales: 0, costs: 0, expenses: 0, otherResults: 0 };
  const rows = Array.isArray(rawRows) ? rawRows : [];
  for (const rawRow of rows) {
    const row = asObject(rawRow);
    const amount = numeric(row.amount_clp);
    switch (String(row.category || "")) {
      case "Ingresos": totals.sales += amount; break;
      case "Costo de ventas": totals.costs += amount; break;
      case "Gastos operacionales": totals.expenses += amount; break;
      default: totals.otherResults += amount; break;
    }
  }
  const grossProfit = totals.sales - totals.costs;
  const operatingProfit = grossProfit - totals.expenses + totals.otherResults;
  return {
    ...totals,
    grossProfit,
    operatingProfit,
    grossMargin: totals.sales ? (grossProfit / totals.sales) * 100 : null,
    operatingMargin: totals.sales ? (operatingProfit / totals.sales) * 100 : null,
  };
}

function emptyDashboardTotals(): DashboardResultTotals {
  return dashboardIncomeTotals([]);
}

function finalizeDashboardTotals(values: Pick<DashboardResultTotals, "sales" | "costs" | "expenses" | "otherResults">): DashboardResultTotals {
  const grossProfit = values.sales - values.costs;
  const operatingProfit = grossProfit - values.expenses + values.otherResults;
  return {
    ...values,
    grossProfit,
    operatingProfit,
    grossMargin: values.sales > 0 ? (grossProfit / values.sales) * 100 : null,
    operatingMargin: values.sales > 0 ? (operatingProfit / values.sales) * 100 : null,
  };
}

function addLedgerLineToDashboard(total: DashboardResultTotals, accountType: string, debit: number, credit: number) {
  if (accountType === "income") total.sales += credit - debit;
  else if (accountType === "cost") total.costs += debit - credit;
  else if (accountType === "expense") total.expenses += debit - credit;
  else if (accountType === "result") total.otherResults += credit - debit;
}

function dashboardVariance(current: number, previous: number) {
  return previous ? ((current - previous) / Math.abs(previous)) * 100 : null;
}

function emptyDashboardExpenseBreakdown(): DashboardExpenseBreakdown {
  return {
    salaries: 0,
    pensionContributions: 0,
    employerContributions: 0,
    laborTotal: 0,
    legalFees: 0,
    otherOperatingExpenses: 0,
    total: 0,
  };
}

function addDashboardExpense(
  breakdown: DashboardExpenseBreakdown,
  classification: string,
  amount: number,
) {
  breakdown.total += amount;
  if (classification === "payroll_expense") breakdown.salaries += amount;
  else if (classification === "payroll_contributions_expense") breakdown.pensionContributions += amount;
  else if (classification === "payroll_employer_expense") breakdown.employerContributions += amount;
  else if (classification === "legal_fees") breakdown.legalFees += amount;
  else breakdown.otherOperatingExpenses += amount;
}

async function readCustomerProfitability(rest: RestClient, url: URL) {
  const today = accountingToday();
  const from = requiredDate(url.searchParams.get("from") || `${today.slice(0, 4)}-01-01`);
  const to = requiredDate(url.searchParams.get("to") || today);
  for (const date of [from, to]) {
    if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new HttpError(400, "Fecha invalida.");
  }
  if (from > to || to > today) throw new HttpError(400, "El periodo debe terminar a mas tardar hoy y comenzar antes del cierre.");
  const limit = Number(url.searchParams.get("limit") || 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, "Limite invalido (1 a 100).");
  const offset = Number(url.searchParams.get("offset") || 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, "Desplazamiento invalido.");
  const query = optionalText(url.searchParams.get("query"), 160);
  const cohort = url.searchParams.get("cohort") || "all";
  if (!["all", "verified", "provisional", "uncalculated", "pending"].includes(cohort)) throw new HttpError(400, "Grupo de clientes inválido.");
  const companies = await selectAllRows(rest, "companies?select=id,rut&order=id.asc");
  const taxCounts = new Map<string, number>();
  for (const c of companies) { const tax = customerTaxId(c.rut); if (hasCustomerTaxId(tax)) taxCounts.set(tax, (taxCounts.get(tax) || 0) + 1); }
  const ambiguousTaxIds = [...taxCounts].filter(([, count]) => count > 1).map(([tax]) => tax);
  let companyTaxId = "", companyId: string | undefined;
  if (url.searchParams.has("companyId")) {
    companyId = requiredUuid(url.searchParams.get("companyId"));
    const company = companies.find(c => c.id === companyId);
    companyTaxId = customerTaxId(company?.rut);
    if (!company || !hasCustomerTaxId(companyTaxId)) throw new HttpError(400, "Empresa sin RUT verificable.");
    if (companies.filter(c => customerTaxId(c.rut) === companyTaxId).length !== 1) throw new HttpError(409, "Hay varias fichas con el mismo RUT. Revisa su identidad.");
  }
  const entities = await selectRows(rest, "accounting_entities?select=id&active=eq.true&limit=2");
  if (entities.length !== 1) throw new HttpError(409, "Se requiere una unica empresa contable activa.");
  const entityId = String(entities[0].id);
  const [documents, accounts, lines, connectionRows] = await Promise.all([
    readSourceDocumentSummaries(path => selectRows(rest, path), entityId, to),
    selectAllRows(rest, `accounting_accounts?select=id,account_type,classification&entity_id=eq.${entityId}&order=id.asc`),
    selectAllRows(rest, `accounting_journal_lines?select=id,account_id,debit_clp,credit_clp,accounting_journal_entries!inner(id,source_document_id,status,entry_date)&accounting_journal_entries.entity_id=eq.${entityId}&accounting_journal_entries.status=in.(posted,reversed)&accounting_journal_entries.entry_date=lte.${to}&order=id.asc`),
    selectRows(rest, "integration_connections?select=last_success_at&provider=eq.facto&limit=1"),
  ]);
  const report = customerProfitability(companyTaxId ? documents.filter(d => customerTaxId(d.counterpart_tax_id) === companyTaxId) : documents,
    lines, accounts, from, to, companyTaxId ? "" : query, limit, offset, { cohort, ambiguousTaxIds, sourceObservedAt: dateTimeValue(connectionRows[0]?.last_success_at) });
  return companyId ? { ...report, companyId, companyTaxId } : report;
}

async function buildDashboardAnalytics(
  rest: RestClient,
  entityId: string,
  asOf: string,
  sources: JsonRecord[],
  accounts: JsonRecord[],
  includeDetails = false,
) {
  const year = Number(asOf.slice(0, 4));
  const currentMonth = Number(asOf.slice(5, 7));
  const yearStart = `${year}-01-01`;
  const priorYear = year - 1;
  const priorAsOf = previousSalesCutoff(asOf);
  const monthRanges = Array.from({ length: currentMonth }, (_, index) => {
    const month = index + 1;
    const monthText = String(month).padStart(2, "0");
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const to = month === currentMonth ? asOf : `${year}-${monthText}-${lastDay}`;
    return { period: `${year}-${monthText}`, label: dashboardMonthLabels[index], from: `${year}-${monthText}-01`, to };
  });

  const warnings: string[] = [];
  const accountTypes = new Map(accounts.map((account) => [String(account.id), String(account.account_type || "")]));
  const accountsById = new Map(accounts.map(account => [String(account.id), account]));
  const sourcesById = new Map(sources.map(source => [String(source.id), source]));
  const accountClassifications = new Map(accounts.map((account) => [String(account.id), String(account.classification || "")]));
  const monthTotals = new Map(monthRanges.map((month) => [month.period, emptyDashboardTotals()]));
  const expenseBreakdown = emptyDashboardExpenseBreakdown();
  let previousYear = emptyDashboardTotals();
  let ledgerLines: JsonRecord[] = [];
  let ledgerReadFailed = false;

  try {
    ledgerLines = await selectAllRows(rest,
      `accounting_journal_lines?select=id,account_id,debit_clp,credit_clp,accounting_journal_entries!inner(id,entry_date,entry_number,description,idempotency_key,source_document_id,status)&accounting_journal_entries.entity_id=eq.${entityId}&accounting_journal_entries.status=in.(posted,reversed)&accounting_journal_entries.entry_date=lte.${asOf}&order=id.asc`,
    );
  } catch (error) {
    ledgerReadFailed = true;
    warnings.push("No se pudo leer el detalle completo del libro mayor; las ventas se presentan desde documentos Facto validados.");
    console.warn("[accounting-center] dashboard ledger detail unavailable", {
      entityId,
      message: error instanceof Error ? error.message : String(error),
    });
  }

  let relevantLedgerLines = 0;
  const exactCostSourceIds = confirmedCostSourceIds(ledgerLines, accounts, asOf);
  for (const line of ledgerLines) {
    const entry = asObject(line.accounting_journal_entries);
    const entryDate = String(entry.entry_date || "");
    const accountType = accountTypes.get(String(line.account_id || "")) || "";
    if (!["income", "cost", "expense", "result"].includes(accountType)) continue;
    const debit = numeric(line.debit_clp);
    const credit = numeric(line.credit_clp);
    if (!debit && !credit) continue;
    if (entryDate >= `${priorYear}-01-01`) relevantLedgerLines += 1;
    if (entryDate >= yearStart && entryDate <= asOf) {
      const total = monthTotals.get(entryDate.slice(0, 7));
      if (total) addLedgerLineToDashboard(total, accountType, debit, credit);
      if (accountType === "expense") {
        addDashboardExpense(
          expenseBreakdown,
          accountClassifications.get(String(line.account_id || "")) || "",
          debit - credit,
        );
      }
    } else if (entryDate >= `${priorYear}-01-01` && entryDate <= priorAsOf) {
      addLedgerLineToDashboard(previousYear, accountType, debit, credit);
    }
  }

  // Bootstrap already read every document. Reuse that snapshot instead of loading
  // the electronic attachments a second time while the first payload is retained.
  const financialDocuments = sources.filter(source => String(source.issued_on || "") >= `${priorYear}-01-01`
    && String(source.issued_on || "") <= asOf)
    .sort((a, b) => String(a.issued_on).localeCompare(String(b.issued_on)) || String(a.id).localeCompare(String(b.id)));

  const rawSalesEvidence = dashboardSalesEvidence(financialDocuments, ledgerLines,
    new Set(accounts.filter(account => account.account_type === "income").map(account => String(account.id))), asOf);
  const creditCostReview = creditNoteCostReview(sources, ledgerLines, accounts, asOf);
  let managementAvailable = !ledgerReadFailed;
  let managementReviews: ReturnType<typeof managementReadModel> = [];
  try {
    const records = await selectAllRows(rest, `accounting_management_cost_reviews?select=*&entity_id=eq.${entityId}&order=source_document_id.asc,revision.desc`);
    const reviewedIds = [...new Set(records.map(r => String(r.source_document_id)))];
    const managementLines: JsonRecord[] = [];
    for (let offset = 0; offset < reviewedIds.length; offset += 100) {
      managementLines.push(...await selectAllRows(rest, `accounting_journal_lines?select=id,account_id,debit_clp,credit_clp,accounting_journal_entries!inner(id,source_document_id,entity_id,status)&accounting_journal_entries.entity_id=eq.${entityId}&accounting_journal_entries.source_document_id=in.(${reviewedIds.slice(offset, offset + 100).join(",")})&order=id.asc`));
    }
    managementReviews = managementReadModel(records, sources, managementLines, accounts);
    if (!ledgerReadFailed) applyManagementNoteReviews(creditCostReview, managementReviews);
  } catch {
    managementAvailable = false;
    warnings.push("No se pudo leer la revision de costos de gestion. El escenario estimado no esta disponible; no se sustituye por cero.");
  }
  const cancellations = cancelledSalesCostExclusions(sources, creditCostReview, rawSalesEvidence, ledgerLines, accounts);
  const salesEvidence = rawSalesEvidence.map(row => ({ ...row, ...(cancellations.has(row.id) ? { costCancellation: cancellations.get(row.id)! } : {}) }));
  const creditCostTotals = creditNoteCostPeriod(creditCostReview, yearStart, asOf);
  if (creditCostTotals.creditNoteCostPending) warnings.push(`${creditCostTotals.creditNoteCostPending} notas de credito requieren verificar su costo o reversa en Facto. El costo neto incluye solo las reversas ya contabilizadas; el resultado permanece provisional hasta conciliar estas notas.`);
  const currentSalesDocuments = salesEvidence.filter(source => source.issuedOn >= yearStart);
  const recognizedSalesDocuments = salesEvidence.filter(source => source.recognizedOn >= yearStart);
  const salesAdjustments = recognizedSalesDocuments.filter(source => source.creditNote && source.posted && source.recognizedOn !== source.issuedOn);
  if (salesAdjustments.length) warnings.push(`${salesAdjustments.length} notas de crédito se contabilizaron en una fecha distinta de su emisión. Revisa el detalle de regularizaciones; las fechas originales se conservan.`);
  const purchaseDocuments = dashboardPurchaseEvidence(financialDocuments, asOf).filter(source => source.issuedOn >= yearStart);
  const pendingInternationalPurchaseDocuments = dashboardPendingInternationalEvidence(financialDocuments, asOf).filter(source => source.issuedOn >= yearStart);
  const unvalidatedPurchases = financialDocuments.filter(source => String(source.document_type).startsWith("purchase_")
    && String(source.issued_on) >= yearStart && !isPostableFactoDocument(source)).length;
  if (unvalidatedPurchases) warnings.push(`${unvalidatedPurchases} documentos de compra tienen importes, identidad o validación pendientes y no se incluyen en las compras validadas. Las facturas extranjeras pendientes con evidencia consistente se muestran por separado.`);
  const pendingSales = currentSalesDocuments.filter(source => !source.posted);
  const salesLedger = new Map([...monthTotals].map(([period, total]) => [period, total.sales]));
  // Supplement by document identity, not by a zero annual/monthly balance.
  for (const document of pendingSales) {
    const total = monthTotals.get(document.issuedOn.slice(0, 7));
    if (total) total.sales += document.netClp;
  }
  const usedDocumentarySales = pendingSales.length > 0;
  if (usedDocumentarySales) {
    warnings.push("Hay documentos Facto cuyo asiento de ingreso aun no esta incorporado al CRM. Esto no confirma que falte en Facto. Las ventas no se duplican; el resultado permanece provisional hasta incorporar los asientos y costos del Libro Diario.");
  }
  for (const document of salesEvidence) {
    if (!document.posted && document.issuedOn >= `${priorYear}-01-01` && document.issuedOn <= priorAsOf) previousYear.sales += document.netClp;
  }

  const monthly = monthRanges.map((month) => ({
    ...month,
    ...finalizeDashboardTotals(monthTotals.get(month.period) || emptyDashboardTotals()),
    ...dashboardDocumentTotals(purchaseDocuments.filter(row => row.issuedOn.slice(0, 7) === month.period), recognizedSalesDocuments.filter(row => row.recognizedOn.slice(0, 7) === month.period)),
    ...dashboardPendingPurchaseTotals(pendingInternationalPurchaseDocuments.filter(row => row.issuedOn.slice(0, 7) === month.period)),
    salesLedger: salesLedger.get(month.period) || 0,
    salesPending: pendingSales.filter(document => document.issuedOn.slice(0, 7) === month.period).reduce((sum, document) => sum + document.netClp, 0),
    salesPendingDocuments: pendingSales.filter(document => document.issuedOn.slice(0, 7) === month.period).length,
    ...dashboardSalesPeriodBridge(salesEvidence, month.from, month.to, monthTotals.get(month.period)?.sales || 0, exactCostSourceIds),
    ...creditNoteCostPeriod(creditCostReview, month.from, month.to),
  }));
  const current = finalizeDashboardTotals(monthly.reduce((accumulator, month) => ({
    sales: accumulator.sales + month.sales,
    costs: accumulator.costs + month.costs,
    expenses: accumulator.expenses + month.expenses,
    otherResults: accumulator.otherResults + month.otherResults,
  }), { sales: 0, costs: 0, expenses: 0, otherResults: 0 }));
  expenseBreakdown.laborTotal = expenseBreakdown.salaries
    + expenseBreakdown.pensionContributions
    + expenseBreakdown.employerContributions;
  expenseBreakdown.total = current.expenses;
  previousYear = finalizeDashboardTotals(previousYear);

  const cancelledWithoutCost = currentSalesDocuments.filter(document => document.costCancellation && document.costCancellation.effectiveOn <= asOf);
  const costDocuments = currentSalesDocuments.filter(document => !document.creditNote && !(document.costCancellation && document.costCancellation.effectiveOn <= asOf));
  if (cancelledWithoutCost.length) warnings.push(`${cancelledWithoutCost.length} ventas anuladas totalmente por notas verificadas se separan del costo nuevo pendiente. Sus ventas, notas y revisiones de reversa se conservan. Documentos: ${cancelledWithoutCost.map(document => document.folio).join(", ")}.`);
  const salesWithExactCost = costDocuments.filter((document) => exactCostSourceIds.has(String(document.id))).length;
  const missingSalesCost = Math.max(0, costDocuments.length - salesWithExactCost);
  if (missingSalesCost > 0) warnings.push("La sincronizacion API de documentos no incluye el Libro Diario. Los costos pendientes en el CRM no equivalen a costo cero en Facto.");
  if (current.sales > 0 && current.costs <= 0) warnings.push("Hay ventas registradas, pero todavía no existe costo de ventas contabilizado para el período.");

  const hasPurchaseEvidence = purchaseDocuments.length > 0 || pendingInternationalPurchaseDocuments.length > 0;
  for (const month of monthly) Object.assign(month, { managementScenario: managementScenario(managementReviews, month.from, month.to, month, managementAvailable) });
  const available = relevantLedgerLines > 0 || currentSalesDocuments.length > 0 || hasPurchaseEvidence;
  const basis = usedDocumentarySales
    ? (relevantLedgerLines > 0 ? "mixed" : "documentary")
    : relevantLedgerLines > 0
    ? "ledger"
    : hasPurchaseEvidence ? "documentary" : "unavailable";
  if (!available && !ledgerReadFailed) warnings.push("No se encontraron asientos ni documentos de venta validados para el período.");

  return {
    available,
    basis,
    ...(includeDetails ? { detail: {
      ledgerAvailable: !ledgerReadFailed,
      sales: salesEvidence.map(row => ({ ...row, exactCost: exactCostSourceIds.has(row.id), counterpart: String(sourcesById.get(row.id)?.counterpart_name || "") })),
      ledger: ledgerLines.flatMap(line => {
        const entry = asObject(line.accounting_journal_entries);
        const account = accountsById.get(String(line.account_id));
        if (!account || !["income", "cost", "expense", "result"].includes(String(account.account_type)) || String(entry.entry_date) < `${priorYear}-01-01` || (!numeric(line.debit_clp) && !numeric(line.credit_clp))) return [];
        const source = sourcesById.get(String(entry.source_document_id));
        return [{ id: String(line.id), sourceId: String(entry.source_document_id || ""), issuedOn: String(source?.issued_on || ""), date: String(entry.entry_date), entryNumber: String(entry.entry_number), description: String(entry.description || ""), status: String(entry.status), accountType: String(account.account_type), accountCode: String(account.code), accountName: String(account.name), debit: numeric(line.debit_clp), credit: numeric(line.credit_clp) }];
      }),
    } } : {}),
    warnings,
    ledgerLines: relevantLedgerLines,
    year,
    from: yearStart,
    to: asOf,
    monthly,
    salesComparison: dashboardSalesComparison(salesEvidence, asOf),
    purchaseDocuments,
    pendingInternationalPurchaseDocuments,
    salesAdjustments,
    creditCostReview,
    current: { ...current,
      managementScenario: managementScenario(managementReviews, yearStart, asOf, { ...current, salesCostMissingDocuments: missingSalesCost, creditNoteCostPending: creditCostTotals.creditNoteCostPending }, managementAvailable),
      ...creditCostTotals,
      ...dashboardSalesPeriodBridge(salesEvidence, yearStart, asOf, current.sales, exactCostSourceIds),
      ...dashboardDocumentTotals(purchaseDocuments, recognizedSalesDocuments),
      ...dashboardPendingPurchaseTotals(pendingInternationalPurchaseDocuments),
      salesLedger: monthly.reduce((sum, month) => sum + month.salesLedger, 0),
      salesPending: pendingSales.reduce((sum, document) => sum + document.netClp, 0),
      salesPendingDocuments: pendingSales.length,
    },
    latestSales: [...currentSalesDocuments].sort((a, b) => b.issuedOn.localeCompare(a.issuedOn) || b.folio.localeCompare(a.folio, "es", { numeric: true })).slice(0, 5),
    previousYear,
    expenseBreakdown,
    comparison: {
      sales: dashboardVariance(current.sales, previousYear.sales),
      grossProfit: dashboardVariance(current.grossProfit, previousYear.grossProfit),
      operatingProfit: dashboardVariance(current.operatingProfit, previousYear.operatingProfit),
    },
    costCoverage: {
      totalSalesDocuments: costDocuments.length,
      cancelledWithoutCost: cancelledWithoutCost.length,
      salesWithExactCost,
      missingSalesCost,
      percentage: costDocuments.length ? (salesWithExactCost / costDocuments.length) * 100 : 0,
    },
  };
}

async function reviewManagementCosts(rest: RestClient, profile: Profile, requestId: string, input: JsonRecord, listOnly: boolean) {
  const entityId = requiredUuid(input.entityId);
  const today = accountingToday();
  if (listOnly && input.sourceId) {
    const source = (await selectRows(rest, `accounting_source_document_summaries?select=*&entity_id=eq.${entityId}&id=eq.${requiredUuid(input.sourceId)}&source_type=eq.FACTO&document_type=like.sales_*&issued_on=lte.${today}&limit=1`))[0];
    if (!source) throw new HttpError(404, "Documento no disponible.");
    try { return { draft: managementDraft(source) }; }
    catch (error) { throw new HttpError(409, error instanceof Error ? error.message : "Detalle incompleto."); }
  }
  const [documents, accounts, lines, records] = await Promise.all([
    readSourceDocumentSummaries(path => selectRows(rest, path), entityId, today),
    selectAllRows(rest, `accounting_accounts?select=*&entity_id=eq.${entityId}&order=id.asc`),
    selectAllRows(rest, `accounting_journal_lines?select=id,account_id,debit_clp,credit_clp,accounting_journal_entries!inner(id,source_document_id,entity_id,entry_date,status)&accounting_journal_entries.entity_id=eq.${entityId}&order=id.asc`),
    selectAllRows(rest, `accounting_management_cost_reviews?select=*&entity_id=eq.${entityId}&order=source_document_id.asc,revision.desc`),
  ]);
  if (listOnly) return { reviews: managementReadModel(records, documents, lines, accounts) };
  if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 50) throw new HttpError(400, "Selecciona de 1 a 50 revisiones.");
  const rows = input.rows.map(asObject), ids = rows.map(r => requiredUuid(r.sourceDocumentId));
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "Hay documentos repetidos en la propuesta.");
  const noteReviews = creditNoteCostReview(documents, lines, accounts, today);
  const previous = latestManagementReviews(records);
  let prepared;
  try {
    prepared = rows.map(row => {
      const source = documents.find(d => d.id === row.sourceDocumentId);
      if (!source || String(source.issued_on) > today) throw new Error("No se encontro un documento vigente de esta empresa.");
      if (sourceHasCostMovement(String(source.id), lines, accounts)) throw new Error(`Documento ${source.folio}: tiene costo, borrador o reversa. No se registrara una estimacion o clasificacion incompatible.`);
      const noteReview = noteReviews.find(r => r.id === source.id);
      const payload = validateManagementInput(row, source, noteReview);
      if (payload.kind === "estimate" && noteReviews.some(r => r.invoiceId === source.id)) throw new Error(`Documento ${source.folio}: sus notas de credito requieren revision conjunta antes de estimar.`);
      const related = payload.kind === "estimate" ? null : documents.find(d => d.id === noteReview?.invoiceId)!;
      return { payload, sourceSnapshot: managementSourceSnapshot(source), relatedId: related?.id ?? null,
        relatedSnapshot: related ? managementSourceSnapshot(related) : null,
        expectedRevision: Number(previous.find(r => r.source_document_id === source.id)?.revision || 0) };
    });
  } catch (error) { throw new HttpError(409, error instanceof Error ? error.message : "La propuesta requiere revision."); }
  const reviewKey = await sha256Text(canonicalReview({ entityId, prepared }));
  const previewRecords = prepared.map(r => ({ id: "", source_document_id: r.payload.sourceDocumentId, related_source_id: r.relatedId,
    revision: r.expectedRevision + 1, created_at: "", payload: r.payload, source_snapshot: r.sourceSnapshot, related_snapshot: r.relatedSnapshot }));
  const preview = { rows: managementReadModel(previewRecords, documents, lines, accounts),
    totalEstimatedClp: prepared.reduce((sum, row) => sum + (row.payload.amountClp || 0), 0), reviewKey };
  if (input.preview === true) return { preview };
  if (input.confirmed !== true || input.reviewKey !== reviewKey) throw new HttpError(409, "La propuesta cambio. Previsualiza y confirma nuevamente; no se guardaron revisiones.");
  try {
    return await rpc(rest, "accounting_save_management_cost_reviews", { p_entity_id: entityId, p_rows: prepared,
      p_actor_id: profile.id, p_correlation_id: requestIdToUuid(requestId) });
  } catch (error) {
    if (error instanceof Error && error.message.includes("management_review_")) throw new HttpError(409, "No se guardo el lote: cambio un documento, una revision o su costo. Actualiza y revisa antes de repetir.");
    throw error;
  }
}

async function createAccount(rest: RestClient, profile: Profile, payload: JsonRecord, requestId: string) {
  const entityId = requiredUuid(payload.entityId);
  const code = requiredText(payload.code, 40).toUpperCase();
  const name = requiredText(payload.name, 160);
  const accountType = requiredText(payload.accountType, 20);
  const classification = requiredText(payload.classification, 80).toLowerCase().replace(/[^a-z0-9_]+/g, "_");
  const parentId = optionalText(payload.parentId, 80);
  const currency = optionalText(payload.currency, 3).toUpperCase() || null;
  const accountTypes = new Set(["asset", "liability", "equity", "income", "cost", "expense", "result"]);
  if (!/^[A-Z0-9]+(?:[.-][A-Z0-9]+)*$/.test(code)) throw new HttpError(400, "El código de cuenta contiene caracteres no permitidos.");
  if (!accountTypes.has(accountType)) throw new HttpError(400, "Tipo de cuenta inválido.");
  if (currency && !/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, "Moneda inválida.");
  const duplicate = await selectRows(rest, `accounting_accounts?select=id&entity_id=eq.${entityId}&code=eq.${encodeURIComponent(code)}&limit=1`);
  if (duplicate.length) throw new HttpError(409, "Ya existe una cuenta con ese código.");
  let level = 1;
  if (parentId) {
    const parents = await selectRows(rest, `accounting_accounts?select=id,level&entity_id=eq.${entityId}&id=eq.${requiredUuid(parentId)}&limit=1`);
    if (!parents[0]) throw new HttpError(400, "La cuenta padre no pertenece a esta empresa.");
    level = Math.min(Number(parents[0].level || 0) + 1, 12);
  }
  const normalBalance = accountType === "asset" || accountType === "cost" || accountType === "expense" ? "debit" : "credit";
  const inserted = await insertRows(rest, "accounting_accounts", [{
    entity_id: entityId,
    code,
    name,
    parent_id: parentId || null,
    level,
    account_type: accountType,
    normal_balance: normalBalance,
    currency,
    classification,
    allows_posting: payload.allowsPosting !== false,
    active: true,
    source_type: "MANUAL",
    metadata: { created_from: "accounting-center" },
  }]);
  const account = inserted[0];
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: "account.created",
    entity_type: "accounting_account",
    entity_id_text: String(account.id),
    correlation_id: requestIdToUuid(requestId),
    new_value: { code, name, account_type: accountType, classification, parent_id: parentId || null },
  }]);
  return { id: String(account.id) };
}

async function requestFactoReceivablesPreview(
  rest: RestClient,
  profile: Profile,
  requestId: string,
  payload: JsonRecord,
) {
  const entity = (await selectRows(rest, "accounting_entities?select=id&active=eq.true&order=created_at.asc&limit=1"))[0];
  if (!entity) throw new HttpError(409, "Falta aplicar la migración contable.");
  const entityId = String(entity.id);
  const fromDate = requiredDate(payload.fromDate);
  const toDate = requiredDate(payload.toDate);
  if (fromDate > toDate) throw new HttpError(400, "La fecha inicial no puede ser posterior a la fecha final.");
  if (toDate > new Date().toISOString().slice(0, 10)) throw new HttpError(400, "La lectura Facto no puede terminar en una fecha futura.");
  const triggerType = optionalText(payload.triggerType, 30) || "manual";
  if (!["manual", "copilot", "development"].includes(triggerType)) throw new HttpError(400, "Origen de sincronización inválido.");
  const correlationId = requestIdToUuid(requestId);
  return asObject(await rpc(rest, "accounting_request_facto_receivables_preview", {
    p_entity_id: entityId,
    p_actor_id: profile.id,
    p_from_date: fromDate,
    p_to_date: toDate,
    p_trigger_type: triggerType,
    p_correlation_id: correlationId,
  }));
}

async function getFactoReceivablesSyncRun(rest: RestClient, rawRunId: string) {
  const runId = requiredUuid(rawRunId);
  const entity = (await selectRows(rest, "accounting_entities?select=id&active=eq.true&order=created_at.asc&limit=1"))[0];
  if (!entity) throw new HttpError(409, "Falta aplicar la migración contable.");
  const run = (await selectRows(rest,
    `integration_sync_runs?select=*&id=eq.${runId}&entity_id=eq.${entity.id}&provider=eq.facto&resource=eq.receivables&limit=1`,
  ))[0];
  if (!run) throw new HttpError(404, "No existe la previsualización Facto solicitada.");
  const taskId = String(run.task_id || "");
  const [items, events] = await Promise.all([
    selectAllRows(rest, `integration_sync_items?select=*&run_id=eq.${runId}&order=action.asc,created_at.asc`),
    taskId
      ? selectRows(rest, `agent_task_events?select=id,level,stage,message,metrics,created_at&task_id=eq.${taskId}&order=created_at.asc&limit=250`)
      : Promise.resolve([]),
  ]);
  return { run, items, events };
}

async function applyFactoReceivablesPreview(
  rest: RestClient,
  profile: Profile,
  requestId: string,
  payload: JsonRecord,
) {
  const runId = requiredUuid(payload.runId);
  const entity = (await selectRows(rest, "accounting_entities?select=id&active=eq.true&order=created_at.asc&limit=1"))[0];
  if (!entity) throw new HttpError(409, "Falta aplicar la migración contable.");
  const run = (await selectRows(rest,
    `integration_sync_runs?select=id,entity_id,status&provider=eq.facto&resource=eq.receivables&id=eq.${runId}&entity_id=eq.${entity.id}&limit=1`,
  ))[0];
  if (!run) throw new HttpError(404, "No existe la previsualización Facto solicitada.");
  const result = asObject(await rpc(rest, "accounting_apply_facto_receivables_sync_run", {
    p_run_id: runId,
    p_actor_id: profile.id,
    p_correlation_id: requestIdToUuid(requestId),
  }));
  return result;
}

async function reviewForeignDocuments(rest: RestClient, profile: Profile, requestId: string, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId), operationId = requiredUuid(payload.operationId);
  const ids = Array.isArray(payload.documentIds) ? payload.documentIds.map(requiredUuid) : [];
  const reason = String(payload.reason || "").trim();
  if (!ids.length || ids.length > 20 || new Set(ids).size !== ids.length || reason.length < 20 || reason.length > 1200)
    throw new HttpError(400, "Selecciona facturas distintas y registra el respaldo de la confirmacion (20 a 1200 caracteres).");
  const operation = (await selectRows(rest, `import_shipments?select=id,reference,title,status,updated_at&id=eq.${operationId}&limit=1`))[0];
  const documents = await selectRows(rest, `accounting_source_documents?select=*&entity_id=eq.${entityId}&id=in.(${ids.join(",")})&order=id.asc`);
  if (!operation || documents.length !== ids.length) throw new HttpError(409, "No se encontro toda la seleccion. Actualiza la lectura.");
  let preview;
  try { preview = foreignDocumentaryReviewPreview(documents, operation, entityId, new Date().toLocaleDateString("en-CA", { timeZone: "America/Santiago" })); }
  catch (error) { throw new HttpError(409, error instanceof Error ? error.message : "La seleccion requiere revision."); }
  const reviewKey = await foreignDocumentaryReviewKey(preview, reason);
  if (payload.preview === true) return { preview: { ...preview, reviewKey } };
  if (payload.confirmed !== true || payload.factoAccountedConfirmed !== true || payload.reviewKey !== reviewKey)
    throw new HttpError(409, "Previsualiza nuevamente y confirma la vinculacion y la contabilizacion informada en Facto.");
  try {
    return asObject(await rpc(rest, "accounting_confirm_foreign_documentary_review", {
      p_entity_id: entityId, p_operation_id: operationId, p_operation_updated_at: preview.operation.updatedAt,
      p_expected: preview.documents.map(row => ({ id: row.id, updatedAt: row.updatedAt })),
      p_reason: reason, p_actor_id: profile.id, p_correlation_id: requestIdToUuid(requestId),
    }));
  } catch (error) {
    if (error instanceof Error && error.message.includes("foreign_review_"))
      throw new HttpError(409, "No se aplico la confirmacion: hay cambios, duplicados, asientos existentes o una seleccion no elegible. Actualiza y revisa las facturas.");
    throw error;
  }
}

async function syncFacto(rest: RestClient, profile: Profile, requestId: string, payload: JsonRecord) {
  // Older open tabs start this mutation on focus/timers without user intent.
  if (payload.triggerType !== "manual") {
    throw new HttpError(409, "Actualiza la pantalla. La sincronización de documentos requiere la acción Actualizar ahora; consultar Finanzas no modifica datos.");
  }
  const entity = (await selectRows(rest, "accounting_entities?select=id&active=eq.true&order=created_at.asc&limit=1"))[0];
  if (!entity) throw new HttpError(409, "Falta aplicar la migración contable.");
  const entityId = String(entity.id);
  const fromDate = requiredDate(payload.fromDate);
  const toDate = requiredDate(payload.toDate);
  if (fromDate > toDate) throw new HttpError(400, "La fecha inicial no puede ser posterior a la fecha final.");
  const controlRest: RestClient = { ...rest, bounded: true };
  const claim = asObject(await rpc(controlRest, "accounting_claim_facto_sync", {
    p_entity_id: entityId, p_from_date: fromDate, p_to_date: toDate,
    p_actor_id: profile.id, p_request_id: requestId,
  }));
  if (claim.acquired !== true) throw new HttpError(409, claim.reason === "legacy_review_required"
    ? `La ejecución anterior ${String(claim.runId)} requiere revisión antes de volver a consolidar.`
    : `Ya existe una consolidación en curso (${String(claim.runId)}).`);
  const runId = requiredUuid(claim.runId);
  const token = requiredUuid(claim.token);
  const leaseArgs = { p_run_id: runId, p_token: token };
  const runtime = startFactoSyncRuntime(() => rpc(controlRest, "accounting_heartbeat_facto_sync", leaseArgs));
  rest = { ...controlRest, signal: runtime.signal, factoLease: { runId, token } };

  try {
    const existingSources = await selectAllRows(rest,
      `accounting_source_documents?select=id,source_key,external_id,document_type,status,folio,issued_on,counterpart_name,total_clp&entity_id=eq.${entityId}&source_type=eq.FACTO&order=created_at.asc`,
    );
    const existingByKey = new Map(existingSources.map((source) => [String(source.source_key), source]));
    const existingByExternal = new Map<string, JsonRecord>();
    for (const source of existingSources) {
      const externalId = String(source.external_id || "");
      const purchase = String(source.source_key || "").includes("purchase") || String(source.document_type || "").includes("purchase");
      const directionKey = `${purchase ? "purchase" : "sale"}:${externalId}`;
      if (externalId && !existingByExternal.has(directionKey)) existingByExternal.set(directionKey, source);
    }

    let accepted = 0;
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let inconsistent = 0;
    let receivables = 0;
    let payables = 0;
    let controls = 0;
    let sourceRecords = 0;
    let backups = 0;
    let reportedBalances = 0;
    let observedFrom: string | null = null;
    let observedTo: string | null = null;
    const includedCanonical = new Set<string>();
    const sourceDocumentByCanonical = new Map<string, string>();
    const backupKeys = new Set<string>();
    // Facto summaries contain the authoritative counterpart and totals. Details
    // remain in the immutable backup, but must not replace the accounting header.
    const orderedResources = ["documents", "purchase_documents", "document_details", "purchase_document_details"];
    for (const resource of orderedResources) {
      const pageSize = resource.includes("details") ? 20 : 100;
      for (let offset = 0; offset < 50000; offset += pageSize) {
        const page = await selectRows(rest,
          `integration_records?select=id,resource,external_id,payload,observed_at,updated_at&provider=eq.facto&resource=eq.${resource}&order=updated_at.asc&limit=${pageSize}&offset=${offset}`,
        );
        if (!page.length) break;
        sourceRecords += page.length;
        const now = new Date().toISOString();
        const pageItems = page.map((record) => {
          const { purchase, externalId } = factoIdentity(asObject(record.payload), resource, String(record.external_id || record.id));
          const normalized = normalizeFactoDocument(asObject(record.payload), purchase, externalId);
          const canonicalKey = `facto:${purchase ? "purchase" : "sale"}:${externalId}`;
          const observedAt = dateTimeValue(record.observed_at);
          if (observedAt && (!observedFrom || observedAt < observedFrom)) observedFrom = observedAt;
          if (observedAt && (!observedTo || observedAt > observedTo)) observedTo = observedAt;
          let decision = "included";
          if (!normalized.issuedOn) decision = "invalid";
          else if (normalized.issuedOn < fromDate || normalized.issuedOn > toDate) decision = "out_of_range";
          else if (purchase !== resource.includes("purchase")) decision = "superseded";
          else if (includedCanonical.has(canonicalKey)) decision = "superseded";
          if (decision === "included") includedCanonical.add(canonicalKey);
          return { record, resource, purchase, externalId, normalized, canonicalKey, decision };
        });

        const includedItems = pageItems.filter((item) => item.decision === "included");
        const sourceKeyByCanonical = new Map<string, string>();
        for (const item of includedItems) {
          includedCanonical.add(item.canonicalKey);
          const directionKey = `${item.purchase ? "purchase" : "sale"}:${item.externalId}`;
          let previous = existingByKey.get(item.canonicalKey) || existingByExternal.get(directionKey);
          if (!previous && item.normalized.documentType === "purchase_document") {
            const workbookMatches = existingSources.filter(source => String(source.source_key).startsWith("facto-workbook:purchase:")
              && source.document_type === "purchase_document" && source.folio === item.normalized.folio
              && source.issued_on === item.normalized.issuedOn && normalizeText(source.counterpart_name) === normalizeText(item.normalized.counterpart)
              && Math.abs(numeric(source.total_clp) - item.normalized.totalClp) < 0.01);
            if (workbookMatches.length === 1) previous = workbookMatches[0];
          }
          if (previous) existingByKey.set(item.canonicalKey, previous);
          const sourceKey = previous ? String(previous.source_key) : item.canonicalKey;
          sourceKeyByCanonical.set(item.canonicalKey, sourceKey);
        }
        for (const item of pageItems) {
          if (item.decision === "invalid") {
            inconsistent += 1;
            skipped += 1;
          } else if (item.decision === "out_of_range") skipped += 1;
        }

        const sourceBatch = includedItems.filter(({ canonicalKey }) => {
          const previous = existingByKey.get(sourceKeyByCanonical.get(canonicalKey) || canonicalKey);
          return !previous || ["pending", "validated", "inconsistent"].includes(String(previous.status));
        }).map(({ record, externalId, normalized, canonicalKey }) => ({
          entity_id: entityId,
          source_type: "FACTO",
          source_id: String(record.id),
          source_key: sourceKeyByCanonical.get(canonicalKey) || canonicalKey,
          document_type: normalized.documentType,
          external_id: externalId,
          folio: normalized.folio,
          counterpart_tax_id: normalized.taxId,
          counterpart_name: normalized.counterpart,
          issued_on: normalized.issuedOn,
          due_on: normalized.dueOn,
          currency: normalized.currency,
          exchange_rate: normalized.exchangeRate,
          net_amount: normalized.net,
          tax_amount: normalized.tax,
          exempt_amount: normalized.exempt,
          total_amount: normalized.total,
          total_clp: normalized.totalClp,
          status: normalized.errors.length ? "inconsistent" : existingByKey.get(sourceKeyByCanonical.get(canonicalKey) || canonicalKey)?.status === "posted" ? "posted" : "validated",
          data_quality: normalized.errors.length ? "inconsistent" : "validated",
          raw_payload: record.payload || {},
          source_created_at: normalized.sourceCreatedAt,
          source_updated_at: record.updated_at,
          observed_at: record.observed_at,
          updated_at: now,
        }));
        const savedSources = sourceBatch.length
          ? await upsertRowsSelected(rest, "accounting_source_documents", sourceBatch, "entity_id,source_type,source_key", "id,source_key,external_id,document_type,status")
          : [];
        const sourceByKey = new Map(savedSources.map((source) => [String(source.source_key), source]));
        const receivableRows: JsonRecord[] = [];
        const payableRows: JsonRecord[] = [];
        for (const item of includedItems) {
          const sourceKey = sourceKeyByCanonical.get(item.canonicalKey) || item.canonicalKey;
          const source = sourceByKey.get(sourceKey);
          if (!source) {
            controls += 1;
            skipped += 1;
            item.decision = "superseded";
            const previous = existingByKey.get(sourceKey);
            if (previous?.id) sourceDocumentByCanonical.set(item.canonicalKey, String(previous.id));
            continue;
          }
          accepted += 1;
          if (existingByKey.has(sourceKey)) updated += 1;
          else inserted += 1;
          if (item.normalized.errors.length) inconsistent += 1;
          sourceDocumentByCanonical.set(item.canonicalKey, String(source.id));
          existingByKey.set(sourceKey, source);
          existingByExternal.set(`${item.purchase ? "purchase" : "sale"}:${item.externalId}`, source);
          const { normalized } = item;
          // Notes change a document balance; they are not a second positive debt.
          if (normalized.documentType.endsWith("_credit_note") || normalized.errors.length) continue;
          // The foreign invoice API supplies acquisition value, not an unpaid balance.
          // Its payable is maintained by the verified collections workbook instead.
          if (normalized.documentType === "purchase_document") continue;
          if (normalized.totalClp <= 0 || !normalized.counterpart) {
            controls += 1;
            continue;
          }
          const common = {
            entity_id: entityId,
            source_document_id: source.id,
            document_number: normalized.folio || item.externalId,
            issued_on: normalized.issuedOn,
            due_on: normalized.dueOn,
            currency: normalized.currency,
            exchange_rate: normalized.exchangeRate,
            original_amount: normalized.total,
            original_amount_clp: normalized.totalClp,
            updated_at: now,
          };
          if (item.purchase) {
            payableRows.push({ ...common, supplier_tax_id: normalized.taxId, supplier_name: normalized.counterpart });
          } else {
            receivableRows.push({ ...common, customer_tax_id: normalized.taxId, customer_name: normalized.counterpart });
          }
        }
        if (receivableRows.length) {
          await upsertRowsSelected(rest, "accounting_receivables", receivableRows, "entity_id,source_document_id", "id");
          receivables += receivableRows.length;
        }
        if (payableRows.length) {
          await upsertRowsSelected(rest, "accounting_payables", payableRows, "entity_id,source_document_id", "id");
          payables += payableRows.length;
        }

        const backupRowsByKey = new Map<string, JsonRecord>();
        for (const item of pageItems) {
          // Facto can expose more than one integration row for the same document.
          // Keep the latest payload in this run instead of failing the whole history load.
          const backupKey = `${item.resource}:${item.externalId}`;
          backupKeys.add(backupKey);
          backupRowsByKey.set(backupKey, {
            run_id: runId,
            integration_record_id: item.record.id,
            resource: item.resource,
            external_id: item.externalId,
            canonical_key: item.canonicalKey,
            document_date: item.normalized.issuedOn,
            observed_at: item.record.observed_at,
            payload_hash: await sha256Text(JSON.stringify(item.record.payload || {})),
            raw_payload: item.record.payload || {},
            decision: item.decision,
            source_document_id: sourceDocumentByCanonical.get(item.canonicalKey) || null,
            validation_errors: item.normalized.errors,
          });
        }
        const backupRows = [...backupRowsByKey.values()];
        if (backupRows.length) {
          await upsertRowsMinimal(rest, "accounting_facto_sync_records", backupRows, "run_id,resource,external_id");
        }
        backups = backupKeys.size;
        await patchRows(rest, "accounting_facto_sync_runs", `id=eq.${runId}`, {
          source_records: sourceRecords,
          in_range_records: accepted,
          inserted_records: inserted,
          updated_records: updated,
          skipped_records: skipped,
          inconsistent_records: inconsistent,
          receivables,
          payables,
          source_observed_from: observedFrom,
          source_observed_to: observedTo,
          updated_at: new Date().toISOString(),
          summary: { request_id: requestId, source: "integration_records/facto", accounting_policy: "document_only", backups, controls, current_resource: resource, current_offset: offset },
        });
        if (page.length < pageSize) break;
      }
    }

    const reportedResult = await syncFactoReportedBalances(rest, profile, requestId, entityId, fromDate, toDate);
    reportedBalances = reportedResult.updated + reportedResult.cleared;

    const status = inconsistent > 0 || controls > 0 ? "partial" : "completed";
    await patchRows(rest, "accounting_facto_sync_runs", `id=eq.${runId}`, {
      source_records: sourceRecords,
      in_range_records: accepted,
      inserted_records: inserted,
      updated_records: updated,
      skipped_records: skipped,
      inconsistent_records: inconsistent,
      receivables,
      payables,
      source_observed_from: observedFrom,
      source_observed_to: observedTo,
      updated_at: new Date().toISOString(),
      summary: {
        request_id: requestId,
        source: "integration_records/facto",
        accounting_policy: "document_only",
        backups,
        controls,
        reported_balances: reportedBalances,
      },
    });
    await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
    await insertRows(rest, "accounting_audit_events", [{
      entity_id: entityId, actor_id: profile.id, action: "facto.history_synced", entity_type: "facto_sync_run",
      entity_id_text: runId, correlation_id: requestIdToUuid(requestId),
      new_value: { from_date: fromDate, to_date: toDate, source_records: sourceRecords, accepted, inserted, updated, skipped, inconsistent, receivables, payables, backups, reported_balances: reportedBalances },
    }]);
    await runtime.stop();
    if (runtime.signal.aborted) throw runtime.signal.reason;
    await rpc(controlRest, "accounting_finish_facto_sync", { ...leaseArgs, p_status: status });
    return { runId, status, fromDate, toDate, read: sourceRecords, accepted, inserted, updated, skipped, inconsistent, receivables, payables, controls, backups, reportedBalances };
  } catch (error) {
    await runtime.stop();
    try {
      await rpc(controlRest, "accounting_finish_facto_sync", {
        ...leaseArgs, p_status: "failed", p_error: "Consolidación interrumpida; puede haber lotes guardados. Revisar antes de reintentar.",
      });
    } catch {
      // A lost response or unavailable database cannot be called a completed rollback.
      throw new HttpError(503, `No se pudo confirmar el cierre de ${runId}. No se garantiza reversión de los lotes; la reserva vencerá y se verificará en el próximo intento.`);
    }
    throw error;
  } finally {
    await runtime.stop();
  }
}

async function syncFactoReportedBalances(
  rest: RestClient,
  profile: Profile,
  requestId: string,
  entityId: string,
  fromDate: string,
  toDate: string,
) {
  const snapshotRecord = (await selectRows(rest,
    "integration_records?select=id,payload,updated_at&provider=eq.facto&resource=eq.financial_snapshots&order=updated_at.desc&limit=1",
  ))[0];
  if (!snapshotRecord) return { updated: 0, cleared: 0, skipped: 0 };
  const collections = asObject(asObject(snapshotRecord.payload).collections);
  const latestBatch = await latestAppliedReceivablesBatch(rest, entityId);
  if (!isFactoSnapshotCurrent(collections, latestBatch)) return { updated: 0, cleared: 0, skipped: 0, reason: "newer_excel_applied" };
  const portfolio = analyzeFactoReceivablesSnapshot(collections);
  if (!portfolio.detailsVerified && !portfolio.canCloseMissing) return { updated: 0, cleared: 0, skipped: 0 };
  const details = portfolio.details;
  if (!details.length && !portfolio.canCloseMissing) return { updated: 0, cleared: 0, skipped: 0 };
  const coverageFrom = String(collections.coverage_from || fromDate);
  const coverageTo = portfolio.asOf || toDate;
  const scopedFrom = coverageFrom > fromDate ? coverageFrom : fromDate;
  const scopedTo = coverageTo < toDate ? coverageTo : toDate;
  if (scopedFrom > scopedTo) return { updated: 0, cleared: 0, skipped: 0 };

  const [sources, receivables] = await Promise.all([
    selectAllRows(rest,
      `accounting_source_documents?select=id,external_id,folio,issued_on,document_type&entity_id=eq.${entityId}&source_type=eq.FACTO&issued_on=gte.${scopedFrom}&issued_on=lte.${scopedTo}`,
    ),
    selectAllRows(rest,
      `accounting_receivables?select=id,source_document_id,original_amount_clp,paid_amount_clp,balance_clp,status,due_on,reported_at,reported_source_batch_id&entity_id=eq.${entityId}`,
    ),
  ]);
  const sourceByExternalId = new Map(sources.flatMap((source) => {
    const value = String(source.external_id || "").trim();
    return value ? [[value, source] as const] : [];
  }));
  const sourcesByFolio = new Map<string, JsonRecord[]>();
  for (const source of sources) {
    const folio = String(source.folio || "").trim();
    if (folio) sourcesByFolio.set(folio, [...(sourcesByFolio.get(folio) || []), source]);
  }
  const receivableBySourceId = new Map(receivables.map((row) => [String(row.source_document_id), row]));
  const reportedAt = dateTimeValue(collections.evidence_observed_at || (collections.source_batch_id === latestBatch?.id ? latestBatch?.created_at : snapshotRecord.updated_at)) || "";
  const canUpdate = (row: JsonRecord) => !["written_off", "voided"].includes(String(row.status))
    && !(collections.source_batch_id && row.reported_source_batch_id === collections.source_batch_id)
    && Boolean(reportedAt && (!row.reported_at || reportedAt >= String(row.reported_at)));
  let updated = 0;
  let cleared = 0;
  let skipped = 0;
  const matchedReceivableIds = new Set<string>();

  for (const detail of details) {
    const evidence = String(detail.balance_source || "");
    if (!isVerifiedFactoReceivableBalanceSource(evidence)) {
      skipped += 1;
      continue;
    }
    if (detail.observed_amount === null || detail.observed_amount === undefined || detail.observed_amount === "") {
      skipped += 1;
      continue;
    }
    const folioMatches = sourcesByFolio.get(String(detail.document_number || "").trim()) || [];
    const source = sourceByExternalId.get(String(detail.document_id || "").trim())
      || (folioMatches.length === 1 ? folioMatches[0] : null);
    const receivable = source ? receivableBySourceId.get(String(source.id)) : null;
    const reportedBalance = numeric(detail.observed_amount);
    const original = numeric(receivable?.original_amount_clp);
    if (!receivable || !canUpdate(receivable) || reportedBalance < 0 || original <= 0 || reportedBalance > original + 0.5) {
      skipped += 1;
      continue;
    }
    await patchRows(rest, "accounting_receivables", `id=eq.${receivable.id}`, {
      reported_paid_amount_clp: Math.max(0, original - reportedBalance),
      reported_balance_clp: reportedBalance,
      reported_at: reportedAt,
      reported_source_batch_id: collections.source_batch_id || null,
      updated_at: new Date().toISOString(),
    });
    matchedReceivableIds.add(String(receivable.id));
    updated += 1;
  }

  if (portfolio.canCloseMissing) {
    const now = new Date().toISOString();
    for (const source of sources) {
      const receivable = receivableBySourceId.get(String(source.id));
      if (!receivable || !canUpdate(receivable) || matchedReceivableIds.has(String(receivable.id))) continue;
      if (!["sales_invoice", "sales_receipt"].includes(String(source.document_type || ""))) continue;
      const original = numeric(receivable.original_amount_clp);
      if (original <= 0) continue;
      await patchRows(rest, "accounting_receivables", `id=eq.${receivable.id}`, {
        reported_paid_amount_clp: original,
        reported_balance_clp: 0,
        reported_at: reportedAt,
        reported_source_batch_id: collections.source_batch_id || null,
        updated_at: now,
      });
      cleared += 1;
    }
  }

  if (updated || cleared || skipped) {
    await insertRows(rest, "accounting_audit_events", [{
      entity_id: entityId,
      actor_id: profile.id,
      action: "facto.reported_balances_synced",
      entity_type: "integration_record",
      entity_id_text: String(snapshotRecord.id),
      correlation_id: requestIdToUuid(requestId),
      new_value: {
        updated,
        cleared,
        skipped,
        reported_at: reportedAt,
        snapshot_as_of: portfolio.asOf,
        snapshot_amount_clp: portfolio.amountClp,
        portfolio_authoritative: portfolio.authoritative,
        details_verified: portfolio.detailsVerified,
        complete_portfolio: portfolio.canCloseMissing,
        policy: "Actualiza la cartera operacional Facto sin modificar abonos ni conciliaciones bancarias.",
      },
    }]);
  }
  return { updated, cleared, skipped };
}

async function syncForeignTrade(rest: RestClient, profile: Profile, requestId: string) {
  const entity = (await selectRows(rest, "accounting_entities?select=id&active=eq.true&order=created_at.asc&limit=1"))[0];
  if (!entity) throw new HttpError(409, "Falta aplicar la migración contable.");
  const entityId = String(entity.id);
  const [operations, suppliers, costs] = await Promise.all([
    selectRows(rest,
      "import_shipments?select=id,supplier_id,reference,title,operation_type,status,value_usd,base_currency,exchange_rate_clp,incoterm,order_date,estimated_arrival,source_label,approved_at,created_at,updated_at,metadata&status=neq.cancelled&order=updated_at.asc&limit=2000",
    ),
    selectRows(rest, "suppliers?select=id,name,company_name,country_code,currency&limit=2000"),
    selectRows(rest,
      "foreign_trade_cost_lines?select=id,operation_id,category,name,amount_original,currency,exchange_rate_clp,amount_clp,source_type,recoverable_tax,notes,metadata,created_at,updated_at&source_type=in.(real,document)&order=updated_at.asc&limit=5000",
    ),
  ]);
  const supplierById = new Map(suppliers.map((supplier) => [String(supplier.id), supplier]));
  const operationById = new Map(operations.map((operation) => [String(operation.id), operation]));
  const now = new Date().toISOString();
  let acceptedOperations = 0;
  let acceptedCosts = 0;
  let inconsistent = 0;

  for (const operation of operations) {
    const operationId = String(operation.id);
    const supplier = supplierById.get(String(operation.supplier_id || ""));
    const currency = validCurrency(operation.base_currency) || "USD";
    const total = numeric(operation.value_usd);
    const exchangeRate = currency === "CLP" ? 1 : numeric(operation.exchange_rate_clp);
    const totalClp = currency === "CLP" ? total : total * exchangeRate;
    const valid = total >= 0 && (currency === "CLP" || exchangeRate > 0);
    await upsertRows(rest, "accounting_source_documents", [{
      entity_id: entityId,
      source_type: "COMERCIO_EXTERIOR",
      source_id: operationId,
      source_key: `operation:${operationId}`,
      document_type: "import_operation",
      external_id: String(operation.reference || operationId),
      folio: String(operation.reference || "") || null,
      counterpart_name: supplier ? String(supplier.company_name || supplier.name || "") || null : null,
      issued_on: dateValue(operation.order_date) || dateValue(operation.created_at),
      due_on: dateValue(operation.estimated_arrival),
      currency,
      exchange_rate: exchangeRate || 1,
      total_amount: total,
      total_clp: totalClp,
      status: valid ? "validated" : "inconsistent",
      data_quality: valid ? "validated" : "inconsistent",
      raw_payload: { ...operation, supplier: supplier || null, accounting_policy: "document_only" },
      source_created_at: dateTimeValue(operation.created_at),
      source_updated_at: dateTimeValue(operation.updated_at),
      observed_at: now,
      updated_at: now,
    }], "entity_id,source_type,source_key");
    acceptedOperations += 1;
    if (!valid) inconsistent += 1;
  }

  for (const cost of costs) {
    const costId = String(cost.id);
    const operation = operationById.get(String(cost.operation_id || ""));
    if (!operation) continue;
    const supplier = supplierById.get(String(operation.supplier_id || ""));
    const currency = validCurrency(cost.currency) || "CLP";
    const total = numeric(cost.amount_original);
    const exchangeRate = currency === "CLP" ? 1 : numeric(cost.exchange_rate_clp);
    const recordedClp = numeric(cost.amount_clp);
    const totalClp = recordedClp || (currency === "CLP" ? total : total * exchangeRate);
    const valid = totalClp > 0 && (currency === "CLP" || exchangeRate > 0);
    await upsertRows(rest, "accounting_source_documents", [{
      entity_id: entityId,
      source_type: "COMERCIO_EXTERIOR",
      source_id: costId,
      source_key: `cost:${costId}`,
      document_type: "import_cost",
      external_id: costId,
      folio: String(operation.reference || "") || null,
      counterpart_name: supplier ? String(supplier.company_name || supplier.name || "") || null : null,
      issued_on: dateValue(cost.created_at) || dateValue(operation.order_date),
      currency,
      exchange_rate: exchangeRate || 1,
      net_amount: cost.recoverable_tax === true ? total : 0,
      tax_amount: 0,
      total_amount: total,
      total_clp: totalClp,
      status: valid ? "validated" : "inconsistent",
      data_quality: valid ? "validated" : "inconsistent",
      raw_payload: {
        ...cost,
        operation_reference: operation.reference,
        operation_title: operation.title,
        accounting_policy: "document_only_requires_review",
      },
      source_created_at: dateTimeValue(cost.created_at),
      source_updated_at: dateTimeValue(cost.updated_at),
      observed_at: now,
      updated_at: now,
    }], "entity_id,source_type,source_key");
    acceptedCosts += 1;
    if (!valid) inconsistent += 1;
  }

  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: "foreign_trade.synced",
    entity_type: "integration",
    entity_id_text: "foreign_trade",
    correlation_id: requestIdToUuid(requestId),
    new_value: {
      operations_read: operations.length,
      operations_accepted: acceptedOperations,
      costs_read: costs.length,
      costs_accepted: acceptedCosts,
      inconsistent,
      policy: "document_only_no_automatic_posting",
    },
  }]);
  return {
    operations: acceptedOperations,
    costs: acceptedCosts,
    inconsistent,
    posted: 0,
    policy: "Los datos se consolidaron como evidencia y requieren revisión antes de contabilizar.",
  };
}

async function mercadoPagoImportContext(rest: RestClient, entityId: string): Promise<ReleaseImportContext> {
  const accounts = await selectRows(rest, `accounting_bank_accounts?select=id&entity_id=eq.${entityId}&institution=eq.Mercado%20Pago&currency=eq.CLP&active=eq.true&limit=2`);
  if (accounts.length !== 1) throw new HttpError(409, "Debe existir una unica cuenta activa Mercado Pago CLP. No se creo ni cambio ninguna cuenta.");
  const bankAccountId = String(accounts[0].id);
  const existing = await selectAllRows(rest, `accounting_bank_transactions?select=*&entity_id=eq.${entityId}&bank_account_id=eq.${bankAccountId}&order=id.asc`);
  const periods = await selectAllRows(rest, `accounting_periods?select=id,starts_on,ends_on,status&entity_id=eq.${entityId}&order=id.asc`);
  return { entityId, bankAccountId, existing, periods };
}

async function applyMercadoPagoRelease(rest: RestClient, profile: Profile, entityId: string, review: MercadoPagoReleaseReview, payload: JsonRecord): Promise<MercadoPagoImportResult> {
  if (payload.confirmed !== true) throw new HttpError(400, "Confirma expresamente el registro de los movimientos revisados.");
  const context = await mercadoPagoImportContext(rest, entityId);
  const plan = await planReleaseImport(review, context);
  if (plan.errors.length || plan.key !== requiredText(payload.reviewKey, 64)) throw new HttpError(409, "La revision cambio o tiene errores. Revisa nuevamente antes de confirmar.");
  if (!plan.counts.new || plan.counts.new > 1000) throw new HttpError(409, "No hay movimientos nuevos aplicables o el lote excede el limite verificable.");
  const now = new Date().toISOString();
  const summary = { source_format: MP_RELEASE_PROFILE, preview_only: true, movements_only: true,
    bank_account_id: context.bankAccountId, report: review.report, review_key: plan.key,
    counts: plan.counts, credits: plan.credits, debits: plan.debits, approved_at: now,
    provider_closing_not_applied: review.closing, legacy_through: plan.legacyThrough };
  const initial = await upsertRows(rest, "accounting_import_batches", [{ entity_id: entityId, source_type: "MERCADO_PAGO",
    import_profile: MP_RELEASE_PROFILE, status: "validated", file_name: review.report.fileName, storage_path: review.evidencePath,
    file_hash: review.hash, row_count: review.rows.length, summary, imported_by: profile.id }], "entity_id,source_type,file_hash", true);
  const batch = initial[0] || (await selectRows(rest, `accounting_import_batches?select=*&entity_id=eq.${entityId}&source_type=eq.MERCADO_PAGO&file_hash=eq.${review.hash}&limit=1`))[0];
  if (!batch || batch.import_profile !== MP_RELEASE_PROFILE) throw new HttpError(409, "El original ya pertenece a otro flujo; requiere revision.");
  const batchId = String(batch.id);
  if (!initial.length) {
    const claimed = await patchRows(rest, "accounting_import_batches", `id=eq.${batchId}&status=in.(partial,failed,previewed)`, { status: "validated", summary, updated_at: now });
    if (claimed.length !== 1) throw new HttpError(409, "Este reporte tiene una aplicacion en curso o incierta. No se reinicio ni duplico.");
  }
  try {
    const fresh = await mercadoPagoImportContext(rest, entityId);
    if ((await planReleaseImport(review, fresh)).key !== plan.key) throw new HttpError(409, "Cambios concurrentes detectados. Revisa nuevamente el reporte.");
    await upsertRows(rest, "accounting_import_rows", plan.items.map(item => ({ batch_id: batchId, row_number: item.rowNumber, fingerprint: item.fingerprint,
      status: item.decision === "new" ? "new" : item.decision === "registered" ? "duplicate" : "skipped",
      normalized_data: { ...review.rows.find(row => row.eventKey === item.eventKey), source_format: MP_RELEASE_PROFILE, decision: item.decision },
      validation_errors: item.decision === "new" || item.decision === "registered" ? [] : [item.decision] })), "batch_id,row_number", true);
    await insertRows(rest, "accounting_audit_events", [{ entity_id: entityId, actor_id: profile.id,
      action: "mercado_pago.release_import_authorized", entity_type: "import_batch", entity_id_text: batchId,
      new_value: { ...summary, evidence_sha256: review.hash, fingerprints: plan.items.filter(item => item.decision === "new").map(item => item.fingerprint) } }]);
    // One atomic INSERT, with the existing unique account/fingerprint constraint. Never update a bank row.
    const created = await upsertRows(rest, "accounting_bank_transactions", buildReleaseTransactions(review, plan, entityId, batchId, profile.id), "bank_account_id,fingerprint", true);
    const persisted = await mercadoPagoImportContext(rest, entityId);
    verifyReleaseTransactions(review, plan, persisted);
    const registered = plan.items.filter(item => item.decision === "new" || item.decision === "registered");
    await patchRows(rest, "accounting_import_rows", `batch_id=eq.${batchId}&status=eq.new&row_number=in.(${registered.map(item => item.rowNumber).join(",")})`, { status: "imported" });
    const imported = created.length;
    const result: MercadoPagoImportResult = { batchId, imported, alreadyRegistered: registered.length - imported,
      excluded: review.rows.length - registered.length,
      credits: Math.round(created.reduce((n,row) => n + Number(row.credit) * 100, 0)) / 100,
      debits: Math.round(created.reduce((n,row) => n + Number(row.debit) * 100, 0)) / 100,
      journalEntriesCreated: 0, reconciled: 0, balancesChanged: false, status: "movements_registered" };
    // A partial selection cannot become evidence of a full statement balance.
    const batchCount = persisted.existing.filter(row => row.import_batch_id === batchId).length;
    await patchRows(rest, "accounting_import_batches", `id=eq.${batchId}`, { status: "partial", new_count: batchCount,
      duplicate_count: registered.length - batchCount, summary: { ...summary, confirmed_at: new Date().toISOString(), result }, updated_at: new Date().toISOString() });
    await insertRows(rest, "accounting_audit_events", [{ entity_id: entityId, actor_id: profile.id, action: "mercado_pago.release_imported",
      entity_type: "import_batch", entity_id_text: batchId, new_value: { ...result, report_id: review.report.id, evidence_sha256: review.hash, review_key: plan.key } }]);
    return result;
  } catch (error) {
    await patchRows(rest, "accounting_import_batches", `id=eq.${batchId}`, { status: "partial", summary: { ...summary, verification_pending: true }, updated_at: new Date().toISOString() }).catch(() => undefined);
    if (error instanceof HttpError && error.status === 409) throw error;
    throw new HttpError(409, "La aplicacion requiere verificar el lote guardado. Revisa nuevamente antes de repetir; no se modificaron movimientos historicos ni se concilio automaticamente.");
  }
}

async function reviewMercadoPagoRelease(rest: RestClient, profile: Profile, entityId: string, original: Awaited<ReturnType<Awaited<ReturnType<typeof releaseReportSession>>["download"]>>) {
  const { report, bytes } = original;
  const accounts = await selectRows(rest, `accounting_bank_accounts?select=id&entity_id=eq.${entityId}&institution=eq.Mercado%20Pago&currency=eq.CLP&active=eq.true&limit=2`);
  if (accounts.length !== 1) throw new HttpError(409, "Debe existir una unica cuenta activa Mercado Pago CLP. No se creo ni cambio ninguna cuenta.");
  const hash = await sha256Bytes(bytes);
  const evidencePath = `${entityId}/mercado-pago/${report.id}/${hash}.csv`;
  const upload = await fetch(`${rest.url}/storage/v1/object/accounting-evidence/${evidencePath}`, {
    method: "POST", headers: { ...serviceHeaders(rest), "Content-Type": "text/csv", "x-upsert": "false" }, body: new Uint8Array(bytes),
  });
  if (!upload.ok) {
    // Immutable originals; on an existing path compare the stored hash instead of overwriting.
    await upload.body?.cancel();
    const stored = await downloadStorage(rest, evidencePath).catch(() => null);
    if (!stored || await sha256Bytes(stored) !== hash) throw new HttpError(502, "No se pudo conservar el original de Mercado Pago.");
  }
  let analysis;
  try { analysis = await readReleaseFile(bytes, report); }
  catch { throw new HttpError(409, "El original fue conservado, pero su estructura no permite una lectura contable completa."); }
  const existing = await selectAllRows(rest, `accounting_bank_transactions?select=id,transaction_date,amount,currency,operation_number,reference,metadata,reconciliation_status&entity_id=eq.${entityId}&bank_account_id=eq.${accounts[0].id}&transaction_date=gte.${chileDay(report.beginDate)}&transaction_date=lte.${chileDay(report.endDate)}&order=id.asc`);
  const comparison = compareReleaseHistory(analysis.rows, existing);
  const checkedAt = new Date().toISOString();
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId, actor_id: profile.id, action: "mercado_pago.release_reviewed", entity_type: "report", entity_id_text: report.id,
    new_value: { report, hash, storage_path: evidencePath, bank_account_id: accounts[0].id, opening: analysis.opening, closing: analysis.closing,
      credits: analysis.credits, debits: analysis.debits, difference: analysis.difference, comparison, errors: analysis.errors, preview_only: true },
  }]);
  const review: MercadoPagoReleaseReview = { ...analysis, hash, evidencePath, checkedAt, comparison };
  review.importPlan = await planReleaseImport(review, await mercadoPagoImportContext(rest, entityId));
  return review;
}

async function previewImport(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const storagePath = requiredText(payload.storagePath, 800);
  const fileName = requiredText(payload.fileName, 220);
  const requestedProfile = requiredText(payload.profile, 60);
  const bytes = await downloadStorage(rest, storagePath);
  const fileHash = await sha256Bytes(bytes);
  const preview = await parseBankWorkbook(bytes, requestedProfile);
  const existingBatch = await selectRows(rest,
    `accounting_import_batches?select=id,status&entity_id=eq.${entityId}&source_type=eq.${sourceType(preview.profile)}&file_hash=eq.${fileHash}&limit=1`,
  );
  const previousPreview = existingBatch[0] || null;
  if (previousPreview && ["imported", "partial"].includes(String(previousPreview.status))) {
    throw new HttpError(409, "Esta cartola ya fue importada. No se modificó el respaldo ni se duplicaron sus movimientos.");
  }
  const bankAccount = await ensureBankAccount(rest, entityId, preview);
  const latestTransactionDate = preview.rows.reduce(
    (latest, row) => row.transaction_date > latest ? row.transaction_date : latest,
    "",
  );
  const suggestedExchangeRate = preview.currency === "CLP"
    ? null
    : (await selectRows(
      rest,
      `accounting_exchange_rates?select=rate,rate_date,source,status&from_currency=eq.${preview.currency}&to_currency=eq.CLP${latestTransactionDate ? `&rate_date=lte.${latestTransactionDate}` : ""}&order=rate_date.desc,created_at.desc&limit=1`,
    ))[0] || null;
  const duplicateRows = await existingBankDuplicateRows(
    rest,
    entityId,
    bankAccount,
    preview.rows,
    preview.requires_existing_account === true,
  );
  const valid = preview.rows.filter((row) => !row.errors.length && !duplicateRows.has(row.row_number));
  const invalid = preview.rows.filter((row) => row.errors.length);
  const duplicates = preview.rows.filter((row) => duplicateRows.has(row.row_number));
  const batchData = {
    entity_id: entityId,
    source_type: sourceType(preview.profile),
    import_profile: preview.profile,
    status: "previewed",
    file_name: fileName,
    storage_path: storagePath,
    file_hash: fileHash,
    row_count: preview.rows.length,
    new_count: valid.length,
    duplicate_count: duplicates.length,
    error_count: invalid.length,
    summary: { currency: preview.currency, account_hint: preview.account_hint, warnings: preview.warnings,
      ...(preview.requires_existing_account ? { requires_existing_account: true, bank_account_id: bankAccount.id } : {}),
    },
    imported_by: profile.id,
    updated_at: new Date().toISOString(),
  };
  let batch: JsonRecord;
  if (previousPreview) {
    await deleteRows(rest, "accounting_import_rows", `batch_id=eq.${previousPreview.id}`);
    batch = (await patchRows(rest, "accounting_import_batches", `id=eq.${previousPreview.id}`, batchData))[0];
  } else {
    batch = (await insertRows(rest, "accounting_import_batches", [batchData]))[0];
  }
  await insertRows(rest, "accounting_import_rows", preview.rows.map((row) => ({
    batch_id: batch.id,
    row_number: row.row_number,
    fingerprint: row.fingerprint,
    status: row.errors.length ? "invalid" : duplicateRows.has(row.row_number) ? "duplicate" : "new",
    normalized_data: row,
    validation_errors: row.errors,
  })));
  return {
    batch,
    bankAccount,
    suggestedExchangeRate,
    summary: { total: preview.rows.length, new: valid.length, duplicates: duplicates.length, errors: invalid.length },
    rows: preview.rows.slice(0, 300).map((row) => ({
      ...row,
      status: row.errors.length ? "invalid" : duplicateRows.has(row.row_number) ? "duplicate" : "new",
    })),
  };
}

async function existingBankDuplicateRows(rest: RestClient, entityId: string, bankAccount: JsonRecord, previewInput: unknown[], exactAccountOnly = false) {
  const duplicateRows = new Set<number>();
  const previewRows = previewInput.map(asObject);
  const validRows = previewRows.filter((row) => !Array.isArray(row.errors) || row.errors.length === 0);
  if (!validRows.length) return duplicateRows;
  // For the new Scotiabank export, a coincident movement on another account is not a duplicate.
  const relatedAccounts = exactAccountOnly ? [{ id: requiredUuid(bankAccount.id) }] : await selectAllRows(rest,
    `accounting_bank_accounts?select=id&entity_id=eq.${entityId}&institution=eq.${encodeURIComponent(String(bankAccount.institution || ""))}&currency=eq.${encodeURIComponent(String(bankAccount.currency || "CLP"))}`,
  );
  const accountIds = relatedAccounts.map((row) => String(row.id)).filter(Boolean);
  const dates = validRows.map((row) => String(row.transaction_date || "")).filter(Boolean).sort();
  if (!accountIds.length || !dates.length) return duplicateRows;
  const existing = await selectAllRows(rest,
    `accounting_bank_transactions?select=id,transaction_date,description,operation_number,reference,amount,currency,fingerprint,reconciliation_status&entity_id=eq.${entityId}&bank_account_id=in.(${accountIds.join(",")})&transaction_date=gte.${dates[0]}&transaction_date=lte.${dates[dates.length - 1]}&reconciliation_status=neq.ignored&order=created_at.asc,id.asc`,
  );
  const used = new Set<string>();

  for (const row of validRows) {
    const match = existing.find((candidate) => !used.has(String(candidate.id)) && String(candidate.fingerprint || "") === String(row.fingerprint || ""));
    if (!match) continue;
    used.add(String(match.id));
    duplicateRows.add(Math.trunc(numeric(row.row_number)));
  }

  for (const row of validRows.filter((candidate) => !duplicateRows.has(Math.trunc(numeric(candidate.row_number))))) {
    const operationKey = bankOperationKey(row);
    if (!operationKey) continue;
    const matches = existing.filter((candidate) => !used.has(String(candidate.id)) && bankOperationKey(candidate) === operationKey);
    if (matches.length !== 1) continue;
    used.add(String(matches[0].id));
    duplicateRows.add(Math.trunc(numeric(row.row_number)));
  }

  const remainingRows = validRows.filter((row) => !duplicateRows.has(Math.trunc(numeric(row.row_number))));
  const previewGroups = new Map<string, JsonRecord[]>();
  for (const row of remainingRows) {
    const key = bankSemanticKey(row);
    previewGroups.set(key, [...(previewGroups.get(key) || []), row]);
  }
  for (const [key, rows] of previewGroups) {
    const matches = existing.filter((candidate) => !used.has(String(candidate.id)) && bankSemanticKey(candidate) === key);
    const count = Math.min(rows.length, matches.length);
    for (let index = 0; index < count; index += 1) {
      duplicateRows.add(Math.trunc(numeric(rows[index].row_number)));
      used.add(String(matches[index].id));
    }
  }
  // Never merge different accounts. Hold new exact matches on a shared ledger
  // for review, both at preview and just before inserting the transactions.
  if (exactAccountOnly && bankAccount.ledger_account_id) {
    const identity = (row: JsonRecord) => {
      const operation = meaningfulBankReference(row.operation_number);
      if (!operation || row.balance == null || row.balance === "" || !Number.isFinite(Number(row.balance))) return "";
      return `${bankSemanticKey(row)}|${operation}|${Number(row.balance).toFixed(4)}`;
    };
    const remaining = validRows.filter(row => !duplicateRows.has(numeric(row.row_number)));
    const incoming = new Set(remaining.map(identity).filter(Boolean));
    if (!incoming.size) return duplicateRows;
    const peers = await selectAllRows(rest,
      `accounting_bank_accounts?select=id&entity_id=eq.${entityId}&id=neq.${bankAccount.id}&ledger_account_id=eq.${bankAccount.ledger_account_id}&institution=eq.${encodeURIComponent(String(bankAccount.institution))}&currency=eq.${bankAccount.currency}`,
    );
    if (peers.length) {
      const otherRows = await selectAllRows(rest,
        `accounting_bank_transactions?select=id,transaction_date,description,operation_number,amount,currency,balance&entity_id=eq.${entityId}&bank_account_id=in.(${peers.map(row => row.id).join(",")})&transaction_date=gte.${dates[0]}&transaction_date=lte.${dates[dates.length - 1]}&reconciliation_status=neq.ignored&order=id.asc`,
      );
      const conflicts = otherRows.filter(row => incoming.has(identity(row)));
      if (conflicts.length) {
        // Rolling statements can repeat a previously reviewed cross-account pair.
        // Require both the excluded copy and its one active original, not just the amount.
        const excluded = await selectAllRows(rest,
          `accounting_bank_transactions?select=id,transaction_date,description,operation_number,amount,currency,balance,metadata&entity_id=eq.${entityId}&bank_account_id=eq.${bankAccount.id}&transaction_date=gte.${dates[0]}&transaction_date=lte.${dates[dates.length - 1]}&reconciliation_status=eq.ignored&metadata->>duplicate_of=not.is.null&order=id.asc`,
        );
        const conflictKeys = new Set(conflicts.map(identity));
        const legacy = await verifiedLegacyBankCopies(rest, entityId, bankAccount,
          excluded.filter(copy => conflictKeys.has(identity(copy))));
        const reviewed = new Set<string>();
        for (const row of remaining) {
          const key = identity(row);
          const originals = conflicts.filter(candidate => identity(candidate) === key);
          if (!originals.length) continue;
          const copies = excluded.filter(copy => identity(copy) === key && originals[0].id &&
            asObject(copy.metadata).duplicate_of === originals[0].id);
          if (originals.length !== 1 || copies.length !== 1 || reviewed.has(key)
            || (asObject(copies[0].metadata).duplicate_reason !== "verified_statement_overlap" && !legacy.has(String(copies[0].id)))) {
            throw new HttpError(409, "Hay movimientos con la misma fecha, operación, descripción, monto y saldo en otra cuenta del mismo mayor. Revisa las cuentas antes de importar la cartola.");
          }
          reviewed.add(key);
          duplicateRows.add(Math.trunc(numeric(row.row_number)));
        }
      }
    }
  }
  return duplicateRows;
}

// Older CLP reviews stored a pointer to the reversal instead of duplicate_reason.
// Recheck the actual journals at both preview and confirmation, without rewriting history.
async function verifiedLegacyBankCopies(rest: RestClient, entityId: string, bank: JsonRecord, copies: JsonRecord[]) {
  const verified = new Set<string>();
  if (bank.institution !== "Scotiabank" || bank.currency !== "CLP") return verified;
  const candidates = copies.filter(copy => {
    const m = asObject(copy.metadata);
    return m.duplicate_reason == null && m.ledger_reversal_pending === false && m.duplicate_review && m.ledger_review
      && m.ledger_reversal_id && copy.id && copy.id !== m.duplicate_of && copy.currency === "CLP"
      && Number.isSafeInteger(Number(copy.amount)) && Number(copy.amount) !== 0;
  });
  for (let i = 0; i < candidates.length; i += 25) {
    const group = candidates.slice(i, i + 25);
    const reversals = group.map(copy => requiredUuid(asObject(copy.metadata).ledger_reversal_id));
    const bankKey = (id: unknown) => "bank-transaction:" + requiredUuid(id);
    const keys = group.flatMap(copy => [bankKey(copy.id), bankKey(asObject(copy.metadata).duplicate_of)]);
    const journals = await selectAllRows(rest,
      `accounting_journal_entries?select=id,entry_date,currency,status,idempotency_key,reversal_of,accounting_journal_lines(account_id,debit_clp,credit_clp)&entity_id=eq.${entityId}&or=(id.in.(${reversals.join(",")}),idempotency_key.in.(${keys.join(",")}))&order=id.asc`,
    );
    for (const copy of group) {
      const m = asObject(copy.metadata);
      const entries = journals.filter(j => j.entry_date === copy.transaction_date && j.currency === "CLP");
      const original = entries.filter(j => j.idempotency_key === bankKey(m.duplicate_of));
      const ignored = entries.filter(j => j.idempotency_key === bankKey(copy.id));
      const reversal = entries.find(j => j.id === m.ledger_reversal_id);
      if (original.length !== 1 || original[0].status !== "posted" || original[0].reversal_of
        || ignored.length !== 1 || ignored[0].status !== "reversed" || ignored[0].reversal_of
        || reversal?.status !== "posted" || reversal.reversal_of !== ignored[0].id) continue;
      const lines = (j: JsonRecord, reverse = false) => {
        if (!Array.isArray(j.accounting_journal_lines) || j.accounting_journal_lines.length !== 2) return "";
        const rows = j.accounting_journal_lines.map(asObject);
        const ledger = rows.find(l => l.account_id === bank.ledger_account_id);
        const other = rows.find(l => l.account_id && l.account_id !== bank.ledger_account_id);
        const amount = Number(copy.amount) * (reverse ? -1 : 1);
        return ledger && other && Number(ledger.debit_clp) === Math.max(amount, 0)
          && Number(ledger.credit_clp) === Math.max(-amount, 0)
          && Number(other.debit_clp) === Math.max(-amount, 0) && Number(other.credit_clp) === Math.max(amount, 0)
          ? String(other.account_id) : "";
      };
      const counterpart = lines(ignored[0]);
      if (counterpart && lines(original[0]) === counterpart && lines(reversal, true) === counterpart) verified.add(String(copy.id));
    }
  }
  return verified;
}

function bankSemanticKey(value: unknown) {
  const row = asObject(value);
  return [
    String(row.transaction_date || ""),
    String(row.currency || "CLP").toUpperCase(),
    numeric(row.amount).toFixed(4),
    normalizeText(row.description),
  ].join("|");
}

function bankOperationKey(value: unknown) {
  const row = asObject(value);
  const reference = meaningfulBankReference(row.operation_number) || meaningfulBankReference(row.reference);
  return reference ? `${String(row.transaction_date || "")}|${String(row.currency || "CLP")}|${numeric(row.amount).toFixed(4)}|${reference}` : "";
}

function meaningfulBankReference(value: unknown) {
  const normalized = normalizeDocumentNumber(value);
  return normalized && !/^0+$/.test(normalized) ? normalized : "";
}

async function getFactoExcelPreview(rest: RestClient, batchId: string) {
  const batch = (await selectRows(rest, `accounting_import_batches?select=*&id=eq.${requiredUuid(batchId)}&limit=1`))[0];
  if (!batch || !["CHECKS", "COLLECTIONS", "PAYMENTS"].includes(String(batch.source_type))) throw new HttpError(404, "Archivo Facto no encontrado.");
  if (!["previewed", "partial"].includes(String(batch.status))) throw new HttpError(409, "Este archivo ya fue aplicado. Actualiza la pantalla.");
  const rows = await selectAllRows(rest, `accounting_import_rows?select=*&batch_id=eq.${batch.id}&order=row_number.asc`);
  if (rows.length !== Number(batch.row_count)) throw new HttpError(409, "El respaldo quedó incompleto. No se puede aplicar.");
  const summary = { ...asObject(batch.summary) };
  if (batch.source_type === "CHECKS") {
    const checks = await selectAllRows(rest, `accounting_checks?select=*&entity_id=eq.${batch.entity_id}`);
    const groups = new Map(rows.filter(row => row.status !== "invalid").map(row => [physicalCheckBusinessKey(asObject(row.normalized_data)), asObject(row.normalized_data)]));
    const updates = [...groups.values()].filter(data => findExistingFactoCheck(checks, data)).length;
    Object.assign(summary, factoCheckStatusSummary(rows.map(row => asObject(row.normalized_data))), { checks_total: groups.size, checks_new: groups.size - updates, checks_update: updates });
  }
  return {
    batch, profile: batch.import_profile, warnings: Array.isArray(summary.warnings) ? summary.warnings : [],
    summary: { ...summary, total: rows.length, new: rows.filter(row => (batch.source_type === "CHECKS" ? ["new", "imported", "duplicate"] : ["new", "imported"]).includes(String(row.status))).length, duplicates: Number(batch.duplicate_count), errors: Number(batch.error_count) },
    rows: rows.map(row => ({ row_number: row.row_number, fingerprint: row.fingerprint, errors: row.validation_errors || [], kind: asObject(row.normalized_data).kind, data: row.normalized_data })),
  };
}

async function readReceivablesControl(rest: RestClient, entityId: string) {
  const to = accountingToday();
  const from = to.slice(0, 4) + "-01-01";
  const accounts = await selectRows(rest, `accounting_accounts?select=id,code,accounting_entities!inner(active)&entity_id=eq.${entityId}&accounting_entities.active=eq.true&classification=eq.receivables&active=eq.true&allows_posting=eq.true`);
  if (accounts.length !== 1) throw new HttpError(409, "No se identificó una cuenta única de Clientes.");
  const journal = "accounting_journal_entries";
  const rec = "accounting_reconciliations";
  const bank = "accounting_bank_transactions";
  const [batch, integrations, lines, documents, receivables, checks, links, deposits] = await Promise.all([
    latestAppliedReceivablesBatch(rest, entityId),
    selectRows(rest, "integration_records?select=payload->collections&provider=eq.facto&resource=eq.financial_snapshots&order=updated_at.desc&limit=1"),
    selectAllRows(rest, `accounting_journal_lines?select=id,debit_clp,credit_clp,${journal}!inner(id,entry_date,status,source_document_id,idempotency_key)&account_id=eq.${accounts[0].id}&${journal}.entity_id=eq.${entityId}&${journal}.status=in.(posted,reversed)&${journal}.entry_date=gte.${from}&${journal}.entry_date=lte.${to}&order=id.asc`),
    selectAllRows(rest, `accounting_source_documents?select=id,external_id,folio,issued_on,document_type,total_clp,counterpart_tax_id,currency,data_quality,references:raw_payload->references&entity_id=eq.${entityId}&source_type=eq.FACTO&document_type=in.(sales_invoice,sales_receipt,sales_credit_note)&status=neq.voided&issued_on=gte.${from}&issued_on=lte.${to}&order=issued_on.desc,id.asc`),
    selectAllRows(rest, `accounting_receivables?select=id,source_document_id,document_number,issued_on,paid_amount_clp&entity_id=eq.${entityId}&order=id.asc`),
    selectAllRows(rest, `accounting_checks?select=id,receivable_id,check_number,received_on,due_on,status,bank_evidence_status,metadata&entity_id=eq.${entityId}&order=id.asc`),
    selectAllRows(rest, `accounting_reconciliation_links?select=id,target_id,allocated_amount_clp,${rec}!inner(id,matched_amount_clp,${bank}!inner(id,transaction_date))&target_type=eq.receivable&${rec}.status=eq.confirmed&${rec}.entity_id=eq.${entityId}&${rec}.${bank}.entity_id=eq.${entityId}&${rec}.${bank}.transaction_date=gte.${from}&${rec}.${bank}.transaction_date=lte.${to}&order=id.asc`),
    selectAllRows(rest, `accounting_bank_transactions?select=id,transaction_date,amount_clp,description,currency,reconciliation_status,locked:metadata->classification_locked&entity_id=eq.${entityId}&reconciliation_status=eq.unmatched&amount_clp=gt.0&currency=eq.CLP&transaction_date=gte.${from}&transaction_date=lte.${to}&order=id.asc`),
  ]);
  // A snapshot is only comparable when tied to this company's confirmed import.
  const collections = asObject(integrations[0]?.collections);
  const snapshot = batch && collections.source_batch_id === batch.id && collections.as_of === asObject(batch.summary).coverage_to
    && collections.coverage_from === asObject(batch.summary).coverage_from ? collections : {};
  const bridgeLines = checks.some(check => asObject(check.metadata).deposit_group)
    ? await selectAllRows(rest, `accounting_journal_lines?select=debit_clp,credit_clp,metadata,accounting_accounts!inner(classification),${journal}!inner(entry_date,status,source_document_id,idempotency_key)&accounting_accounts.classification=eq.suspense_asset&metadata->>snapshot_id=not.is.null&${journal}.entity_id=eq.${entityId}&${journal}.entry_date=gte.${from}&${journal}.entry_date=lte.${to}&order=id.asc`)
    : [];
  return buildReceivablesControl({ from, to, account: String(accounts[0].code), lines, bridgeLines, documents, receivables, checks, links, deposits, snapshot });
}

async function latestAppliedReceivablesBatch(rest: RestClient, entityId: string) {
  const batches = await selectAllRows(rest, `accounting_import_batches?select=id,created_at,summary&entity_id=eq.${entityId}&source_type=eq.COLLECTIONS&status=in.(imported,partial)&error_count=eq.0&order=created_at.desc,id.desc`);
  return batches.filter(batch => asObject(batch.summary).confirmed_at && asObject(batch.summary).receivables_complete !== false && numeric(asObject(batch.summary).receivables_documents) > 0)
    .sort((a, b) => String(asObject(b.summary).coverage_to || "").localeCompare(String(asObject(a.summary).coverage_to || "")) || String(b.created_at).localeCompare(String(a.created_at)))[0] || null;
}

async function assertFactoPortfolioIsCurrent(rest: RestClient, batch: JsonRecord) {
  const incoming = asObject(batch.summary);
  const applied = await selectAllRows(rest, `accounting_import_batches?select=id,created_at,summary&entity_id=eq.${batch.entity_id}&source_type=eq.COLLECTIONS&status=in.(imported,partial)&error_count=eq.0&order=created_at.desc,id.desc`);
  for (const previous of applied) {
    if (previous.id === batch.id) continue;
    const summary = asObject(previous.summary);
    if (!summary.confirmed_at) continue;
    const sharesScope = ["receivables", "payables"].some(kind => numeric(incoming[`${kind}_documents`]) > 0 && numeric(summary[`${kind}_documents`]) > 0);
    const overlaps = String(incoming.coverage_from || "") <= String(summary.coverage_to || "") && String(summary.coverage_from || "") <= String(incoming.coverage_to || "");
    const newer = String(summary.coverage_to || "") > String(incoming.coverage_to || "") || (summary.coverage_to === incoming.coverage_to && String(previous.created_at) > String(batch.created_at));
    if (sharesScope && overlaps && newer) throw new HttpError(409, "Ya hay un Excel más reciente aplicado para esta cartera. El archivo anterior no reemplazará sus saldos.");
  }
}

function isFactoSnapshotCurrent(collections: JsonRecord, batch: JsonRecord | null) {
  if (!batch) return true;
  if (collections.source_batch_id === batch.id) return true;
  // Updating the integration record does not make the underlying report newer.
  const cutoff = String(asObject(batch.summary).coverage_to || "");
  const asOf = String(collections.as_of || "");
  if (!asOf || asOf < cutoff) return false;
  if (collections.mode === "facto_excel") return false;
  const observed = dateTimeValue(collections.evidence_observed_at || collections.observed_at);
  return asOf > cutoff || Boolean(observed && observed > String(batch.created_at));
}

async function readReportedPurchaseSources(rest: RestClient, entityId: string, preview: FactoExcelPreview, sources: JsonRecord[]) {
  const folios = [...new Set(preview.rows.filter(row => row.data.document_type === "purchase_invoice"
    && !sources.some(source => source.source_type === "FACTO" && source.folio === row.data.document_number
      && source.issued_on === row.data.issued_on && source.document_type === row.data.document_type
      && normalizeTaxForMatch(source.counterpart_tax_id) === normalizeTaxForMatch(row.data.counterpart_tax_id)
      && ["validated", "posted"].includes(String(source.status)) && source.data_quality === "validated"))
    .map(row => String(row.data.document_number)))];
  if (!folios.length) return [];
  if (folios.some(folio => !/^\d+$/.test(folio))) throw new HttpError(409, "Folio de compra sin identidad verificable.");
  const entity = (await selectRows(rest, `accounting_entities?select=tax_id&id=eq.${entityId}&limit=1`))[0];
  const records: JsonRecord[] = [];
  for (let offset = 0; offset < folios.length; offset += 50) {
    records.push(...await selectAllRows(rest, `integration_records?select=id,resource,external_id,payload,observed_at,updated_at&provider=eq.facto&resource=in.(purchase_documents,purchase_document_details)&payload->>document_number=in.(${folios.slice(offset, offset + 50).join(",")})&order=id.asc`));
  }
  return reportedPurchaseSources(records, String(entity?.tax_id || ""));
}

async function previewFactoExcel(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const storagePath = requiredText(payload.storagePath, 800);
  const fileName = requiredText(payload.fileName, 220);
  const requestedProfile = requiredText(payload.profile, 80);
  const bytes = await downloadStorage(rest, storagePath);
  const fileHash = await sha256Bytes(bytes);
  let preview = await parseFactoExcelWorkbook(bytes, requestedProfile);
  const today = accountingToday();
  if (preview.summary.source_format === "facto_generic_documents_v1" && payload.completeReport === true) {
    const sources = await readSourceDocumentSummaries(path => selectRows(rest, path), entityId);
    const reportedPurchases = await readReportedPurchaseSources(rest, entityId, preview, sources);
    try { preview = verifyGenericUnpaidSources(preview, sources, reportedPurchases); }
    catch (error) { throw new HttpError(409, error instanceof Error ? error.message : "No se pudo verificar el reporte completo."); }
  }
  let portfolioSummary: JsonRecord = {};
  if (preview.profile === "facto_unpaid_documents" && preview.summary.preview_only !== true) {
    if (payload.completeReport !== true) throw new HttpError(400, "Confirma que el reporte de impagos está completo y sin filtros de cliente o proveedor.");
    const coverageTo = payload.toDate ? requiredDate(payload.toDate) : today;
    const coverageFrom = payload.fromDate ? requiredDate(payload.fromDate) : `${coverageTo.slice(0, 4)}-01-01`;
    if (coverageFrom > coverageTo || coverageTo > today) {
      throw new HttpError(400, "El período del respaldo Facto es inválido.");
    }
    const outOfRange = preview.rows.filter((row) => {
      const issuedOn = String(asObject(row.data).issued_on || "");
      return issuedOn && (issuedOn < coverageFrom || issuedOn > coverageTo);
    });
    if (outOfRange.length) {
      throw new HttpError(409, `El archivo contiene ${outOfRange.length} documento(s) fuera del período seleccionado.`);
    }
    const receivableRows = preview.rows.filter((row) => factoOpenBalanceKind(asObject(row.data)) === "receivable");
    const payableRows = preview.rows.filter((row) => factoOpenBalanceKind(asObject(row.data)) === "payable");
    portfolioSummary = {
      portfolio_complete: true,
      receivables_complete: receivableRows.length > 0,
      payables_complete: payableRows.length > 0,
      coverage_from: coverageFrom,
      coverage_to: coverageTo,
      receivables_documents: receivableRows.length,
      receivables_total_clp: receivableRows.reduce((sum, row) => sum + numeric(asObject(row.data).reported_balance_clp), 0),
      payables_documents: payableRows.length,
      payables_total_clp: payableRows.reduce((sum, row) => sum + numeric(asObject(row.data).reported_balance_clp), 0),
      evidence_sha256: fileHash,
    };
    if (!receivableRows.length) preview.warnings.push("El archivo no contiene cuentas por cobrar: la cartera de clientes existente se conserva.");
    if (!payableRows.length) preview.warnings.push("El archivo no contiene cuentas por pagar: las obligaciones existentes se conservan.");
  }
  const existingBatch = await selectRows(rest,
    `accounting_import_batches?select=*&entity_id=eq.${entityId}&source_type=eq.${preview.source_type}&file_hash=eq.${fileHash}&limit=1`,
  );
  const saved = existingBatch[0];
  if (preview.source_type === "COLLECTIONS" && saved?.status === "previewed") {
    if (preview.summary.source_format === verifiedUnpaidFormat && asObject(saved.summary).preview_only === true) {
      const rows = await selectAllRows(rest, `accounting_import_rows?select=*&batch_id=eq.${saved.id}&order=row_number.asc`);
      if (rows.some(row => row.status !== "new") || rows.length !== Number(saved.row_count)) {
        throw new HttpError(409, "Este respaldo ya tiene filas procesadas o incompletas. No se reemplazara su revision.");
      }
      try { assertUnpaidRowsMatch(preview, rows, true); }
      catch (error) { throw new HttpError(409, error instanceof Error ? error.message : "El original no coincide con la revision guardada."); }
      // Keep the original batch, file and fingerprints. The read-only policy stays
      // in place until every row has been verified; a failed upgrade can be retried.
      await patchRows(rest, "accounting_import_batches", `id=eq.${saved.id}&status=eq.previewed`, {
        summary: { ...asObject(saved.summary), preview_only: true },
      });
      for (const row of preview.rows) {
        await patchRows(rest, "accounting_import_rows", `batch_id=eq.${saved.id}&row_number=eq.${row.row_number}&status=eq.new`, {
          normalized_data: { kind: row.kind, ...row.data },
        });
      }
      await patchRows(rest, "accounting_import_batches", `id=eq.${saved.id}&status=eq.previewed`, {
        summary: { ...preview.summary, ...portfolioSummary, warnings: preview.warnings,
          evidence_kind: "facto_excel", source_verified_by: profile.id, source_verified_at: new Date().toISOString() },
      });
    }
    return await getFactoExcelPreview(rest, String(saved.id));
  }
  if (preview.source_type === "CHECKS" && saved?.status === "previewed" && asObject(saved.summary).checks_total !== undefined) {
    const rows = await selectAllRows(rest, `accounting_import_rows?select=*&batch_id=eq.${saved.id}&order=row_number.asc`);
    if (rows.length !== Number(saved.row_count)) throw new HttpError(409, "El respaldo anterior quedó incompleto y requiere revisión.");
    return {
      batch: saved, profile: preview.profile, warnings: preview.warnings,
      summary: { total: saved.row_count, new: saved.new_count, duplicates: saved.duplicate_count, errors: saved.error_count, ...asObject(saved.summary), ...factoCheckStatusSummary(rows.map(row => asObject(row.normalized_data))) },
      rows: rows.map((row) => ({ row_number: row.row_number, kind: "check", fingerprint: row.fingerprint, errors: row.validation_errors || [], data: row.normalized_data })),
    };
  }
  if (existingBatch.length) throw new HttpError(409, "Este respaldo Facto ya fue cargado. El original anterior permanece guardado y no se duplicó.");

  const duplicateSet = await existingFactoExcelDuplicates(rest, entityId, preview);
  if (preview.source_type === "CHECKS") {
    const checks = await selectAllRows(rest, `accounting_checks?select=*&entity_id=eq.${entityId}`);
    const groups = new Map(preview.rows.filter((row) => !row.errors.length).map((row) => [physicalCheckBusinessKey(row.data), row.data]));
    let updates = 0;
    for (const data of groups.values()) if (findExistingFactoCheck(checks, data)) updates += 1;
    portfolioSummary = { checks_total: groups.size, checks_new: groups.size - updates, checks_update: updates };
  }
  const valid = preview.rows.filter((row) => !row.errors.length && !duplicateSet.has(row.fingerprint));
  const invalid = preview.rows.filter((row) => row.errors.length);
  const duplicates = preview.rows.filter((row) => !row.errors.length && duplicateSet.has(row.fingerprint));
  const batch = (await insertRows(rest, "accounting_import_batches", [{
    entity_id: entityId,
    source_type: preview.source_type,
    import_profile: preview.profile,
    status: "previewed",
    file_name: fileName,
    storage_path: storagePath,
    file_hash: fileHash,
    row_count: preview.rows.length,
    new_count: valid.length,
    duplicate_count: duplicates.length,
    error_count: invalid.length,
    summary: { ...preview.summary, ...portfolioSummary, warnings: preview.warnings, evidence_kind: "facto_excel",
      ...(preview.summary.source_format === verifiedUnpaidFormat ? { source_verified_by: profile.id, source_verified_at: new Date().toISOString() } : {}) },
    imported_by: profile.id,
  }]))[0];
  await insertRows(rest, "accounting_import_rows", preview.rows.map((row) => ({
    batch_id: batch.id,
    row_number: row.row_number,
    fingerprint: row.fingerprint,
    status: row.errors.length ? "invalid" : duplicateSet.has(row.fingerprint) ? "duplicate" : "new",
    normalized_data: { kind: row.kind, ...row.data },
    validation_errors: row.errors,
  })));
  return {
    batch,
    profile: preview.profile,
    warnings: preview.warnings,
    summary: { total: preview.rows.length, new: valid.length, duplicates: duplicates.length, errors: invalid.length, ...preview.summary, ...portfolioSummary },
    rows: preview.rows,
  };
}

async function revalidateVerifiedUnpaidBatch(rest: RestClient, batch: JsonRecord, rows: JsonRecord[], sources: JsonRecord[]) {
  const summary = asObject(batch.summary);
  if (summary.source_format !== verifiedUnpaidFormat || summary.preview_only !== false
    || summary.portfolio_complete !== true || summary.evidence_sha256 !== batch.file_hash
    || rows.length !== Number(batch.row_count) || Number(batch.error_count) !== 0) {
    throw new HttpError(409, "La validacion documental de este reporte esta incompleta.");
  }
  const from = requiredDate(summary.coverage_from);
  const to = requiredDate(summary.coverage_to);
  if (from > to || to > accountingToday()) throw new HttpError(409, "El periodo del reporte no es valido.");
  const bytes = await downloadStorage(rest, requiredText(batch.storage_path, 800));
  if (await sha256Bytes(bytes) !== batch.file_hash) throw new HttpError(409, "El archivo original cambio desde la previsualizacion.");
  let original = await parseFactoExcelWorkbook(bytes, "facto_unpaid_documents");
  const reportedPurchases = await readReportedPurchaseSources(rest, String(batch.entity_id), original, sources);
  try {
    original = verifyGenericUnpaidSources(original, sources, reportedPurchases);
    assertUnpaidRowsMatch(original, rows);
  } catch (error) {
    throw new HttpError(409, error instanceof Error ? error.message : "La evidencia ya no coincide con la previsualizacion.");
  }
  if (original.rows.some(row => String(row.data.issued_on) < from || String(row.data.issued_on) > to)) {
    throw new HttpError(409, "El original contiene documentos fuera del periodo confirmado.");
  }
  for (const key of ["receivables_documents", "payables_documents", "receivables_total_clp", "payables_total_clp", "source_verified_documents"]) {
    if (!Number.isFinite(Number(summary[key])) || Math.abs(Number(summary[key]) - Number(original.summary[key])) > 0.011) {
      throw new HttpError(409, "El resumen guardado no cuadra con el Excel original.");
    }
  }
  return reportedPurchases;
}

async function revalidateFactoCheckBatch(rest: RestClient, batch: JsonRecord, rows: JsonRecord[]) {
  const bytes = await downloadStorage(rest, requiredText(batch.storage_path, 800));
  if (await sha256Bytes(bytes) !== batch.file_hash) throw new HttpError(409, "El original de cheques cambio desde la revision.");
  const original = await parseFactoExcelWorkbook(bytes, String(batch.import_profile));
  if (original.source_type !== "CHECKS" || original.rows.some(row => row.errors.length)) {
    throw new HttpError(409, "El original de cheques contiene errores o no corresponde al perfil confirmado.");
  }
  try { assertUnpaidRowsMatch(original, rows); }
  catch { throw new HttpError(409, "La previsualizacion de cheques difiere del archivo original. No se aplicaron cambios."); }
}

async function confirmFactoExcel(rest: RestClient, profile: Profile, requestId: string, payload: JsonRecord) {
  const batchId = requiredUuid(payload.batchId);
  const batch = (await selectRows(rest, `accounting_import_batches?select=*&id=eq.${batchId}&limit=1`))[0];
  if (!batch) throw new HttpError(404, "Respaldo Facto no encontrado.");
  if (!["COLLECTIONS", "PAYMENTS", "CHECKS"].includes(String(batch.source_type))) {
    throw new HttpError(400, "Este archivo no corresponde a un respaldo complementario de Facto.");
  }
  // Server-owned parser policy, never the caller's completeReport assertion.
  if (asObject(batch.summary).preview_only === true
    || asObject(batch.summary).source_format === "facto_generic_documents_v1") {
    throw new HttpError(409, "Este listado general Facto es solo de previsualización. No se actualizarán saldos ni se cerrarán documentos ausentes.");
  }
  if (batch.status === "imported") {
    return { imported: Number(batch.new_count || 0), existing: true, summary: asObject(batch.summary) };
  }

  const entityId = String(batch.entity_id);
  const collection = String(batch.source_type) === "COLLECTIONS";
  const checks = String(batch.source_type) === "CHECKS";
  if ((collection || checks) && Number(batch.error_count || 0) > 0) throw new HttpError(409, "El Excel contiene errores. No se actualizará ningún registro hasta corregirlos.");
  if (collection) await assertFactoPortfolioIsCurrent(rest, batch);
  // A retry needs the complete portfolio, including rows already applied before a network interruption.
  const importRows = await selectAllRows(rest, `accounting_import_rows?select=*&batch_id=eq.${batchId}&status=${checks ? "in.(new,imported,duplicate)" : collection ? "in.(new,imported)" : "eq.new"}&order=row_number.asc`);
  if (checks && (!importRows.length || importRows.length !== Number(batch.row_count))) throw new HttpError(409, "El respaldo no contiene todas las filas de cheques. Vuelve a cargar el archivo completo.");
  if (checks) await revalidateFactoCheckBatch(rest, batch, importRows);
  // Defense in depth for a stale or altered batch summary.
  if (collection && importRows.some((row) => asObject(row.normalized_data).source_format === "facto_generic_documents_v1")) {
    throw new HttpError(409, "El archivo contiene un listado general Facto de solo previsualización. No se actualizarán registros.");
  }
  const sourceDocuments = (await readSourceDocumentSummaries((path) => selectRows(rest, path), entityId))
    .filter((row) => row.source_type === "FACTO");
  let reportedPurchases: JsonRecord[] = [];
  if (collection && (asObject(batch.summary).source_format === verifiedUnpaidFormat
    || importRows.some(row => asObject(row.normalized_data).source_format === verifiedUnpaidFormat))) {
    reportedPurchases = await revalidateVerifiedUnpaidBatch(rest, batch, importRows, sourceDocuments);
  }
  const receivables = await selectAllRows(rest, `accounting_receivables?select=*&entity_id=eq.${entityId}`);
  const payables = await selectAllRows(rest, `accounting_payables?select=*&entity_id=eq.${entityId}`);
  const batchSummary = asObject(batch.summary);
  const portfolioAsOf = String(batchSummary.coverage_to || new Date().toISOString().slice(0, 10));
  const receivableBySource = new Map(receivables.map((row) => [String(row.source_document_id), row]));
  const payableBySource = new Map(payables.map((row) => [String(row.source_document_id), row]));
  let imported = 0;
  let linked = 0;
  let unmatched = 0;
  let checkReceivableLinksPending = 0;
  let duplicates = 0;
  let adjustmentDocuments = 0;
  let informationalDocuments = 0;
  const duplicateImportRowIds: string[] = [];
  const processedImportRowIds: string[] = [];
  const outstandingReceivableIds = new Set<string>();
  const outstandingPayableIds = new Set<string>();

  if (String(batch.source_type) === "COLLECTIONS") {
    if (importRows.length !== Number(batch.row_count)) throw new HttpError(409, "El respaldo no contiene todas las filas del Excel. No se actualizarán los saldos.");
    if (batchSummary.source_format === verifiedUnpaidFormat) {
      const represented = new Set(importRows.map(row => String(asObject(row.normalized_data).verified_source_document_id)));
      const coveredSources = new Set(sourceDocuments.filter(source => String(source.issued_on) >= String(batchSummary.coverage_from)
        && String(source.issued_on) <= portfolioAsOf).map(source => String(source.id)));
      const newerAbsent = [...receivables, ...payables].some(target => coveredSources.has(String(target.source_document_id))
        && !represented.has(String(target.source_document_id)) && target.reported_source_batch_id !== batchId
        && String(target.reported_at || "") > String(batch.created_at || "9999"));
      if (newerAbsent) throw new HttpError(409, "Hay saldos ausentes actualizados despues de este archivo. Revisa un reporte nuevo antes de confirmar.");
    }
    // Old previews may include guide amounts in their approved debt totals.
    if (importRows.some((row) => {
      const data = asObject(row.normalized_data);
      return isFactoDispatchGuide(data.document_type, data.document_type_label) && data.balance_kind !== "informational";
    })) throw new HttpError(409, "Esta previsualización antigua incluye guías de despacho como deuda. Carga un nuevo reporte Facto para excluirlas antes de confirmar.");
    for (const row of importRows) {
      const data = asObject(row.normalized_data);
      const kind = factoOpenBalanceKind(data);
      if (!kind) continue;
      const source = findFactoSourceDocument(sourceDocuments, data);
      const target = source ? (kind === "payable" ? payableBySource : receivableBySource).get(String(source.id)) : null;
      if (target && ["voided", "written_off"].includes(String(target.status))) throw new HttpError(409, `El documento ${data.document_number} fue anulado o castigado en el CRM. Requiere revisión antes de actualizarlo.`);
      if (target && target.reported_source_batch_id !== batchId && String(target.reported_at || "") > String(batch.created_at || "9999")) {
        throw new HttpError(409, "Hay saldos actualizados después de esta previsualización. Carga un reporte actualizado antes de confirmar.");
      }
    }
    for (const row of importRows) {
      const data = asObject(row.normalized_data);
      const balanceKind = factoOpenBalanceKind(data);
      if (!balanceKind) {
        if (data.balance_kind === "adjustment" || String(data.document_type || "").endsWith("_credit_note")) adjustmentDocuments += 1;
        else informationalDocuments += 1;
        imported += 1;
        processedImportRowIds.push(String(row.id));
        continue;
      }
      const direction = balanceKind === "receivable" ? "sale" : "purchase";
      let source = findFactoSourceDocument(sourceDocuments, data);
      let target = source
        ? direction === "sale" ? receivableBySource.get(String(source.id)) : payableBySource.get(String(source.id))
        : null;
      if (!target) {
        const created = await ensureFactoWorkbookDocument(rest, entityId, batch, row, data, source,
          reportedPurchases.find(item => item.source_key === data.verified_source_key));
        source = created.source;
        target = created.target;
        if (!sourceDocuments.some((document) => document.id === source!.id)) sourceDocuments.push(source);
        if (direction === "sale") receivableBySource.set(String(source.id), target);
        else payableBySource.set(String(source.id), target);
      }
      if (!target) {
        unmatched += 1;
        continue;
      }
      if (["voided", "written_off"].includes(String(target.status)) || target.reported_source_batch_id !== batchId
        && String(target.reported_at || "") > String(batch.created_at || "9999")) {
        throw new HttpError(409, "La cuenta corriente cambio durante la importacion. Revisa el reporte antes de reintentar.");
      }
      const reportedPaid = Math.max(0, numeric(data.reported_paid_clp));
      const reportedBalance = Math.max(0, numeric(data.reported_balance_clp));
      const dueOn = String(target.due_on || "");
      const status = reportedBalance <= 0.5
        ? "paid"
        : reportedPaid > 0
        ? "partial"
        : dueOn && dueOn < portfolioAsOf
        ? "overdue"
        : "pending";
      const table = direction === "sale" ? "accounting_receivables" : "accounting_payables";
      await patchRows(rest, table, `id=eq.${target.id}`, {
        reported_paid_amount_clp: reportedPaid,
        reported_balance_clp: reportedBalance,
        reported_at: new Date().toISOString(),
        reported_source_batch_id: batchId,
        status,
        updated_at: new Date().toISOString(),
      });
      imported += 1;
      linked += 1;
      if (balanceKind === "receivable") outstandingReceivableIds.add(String(target.id));
      else outstandingPayableIds.add(String(target.id));
      processedImportRowIds.push(String(row.id));
    }
  } else if (String(batch.source_type) === "CHECKS") {
    const result = await consolidateFactoCheckRows(rest, entityId, batchId, importRows, sourceDocuments, receivables, String(batch.created_at || ""));
    imported = result.checks;
    linked = result.linkedAllocations;
    unmatched = result.unmatchedAllocations;
    checkReceivableLinksPending = result.receivableLinksPending;
    processedImportRowIds.push(...importRows.map((row) => String(row.id)));
  } else {
    const profileName = String(batch.import_profile || "facto_cash");
    const paymentRows: JsonRecord[] = [];
    const existingEvents = await selectAllRows(rest,
      `accounting_payment_events?select=fingerprint&entity_id=eq.${entityId}`,
    );
    const existingFingerprints = new Set(existingEvents.map((row) => String(row.fingerprint)));
    const expectedAccounts = new Map<string, JsonRecord | null>();
    for (const row of importRows) {
      const data = asObject(row.normalized_data);
      const fingerprint = String(row.fingerprint || "");
      if (existingFingerprints.has(fingerprint)) {
        duplicates += 1;
        duplicateImportRowIds.push(String(row.id));
        continue;
      }
      existingFingerprints.add(fingerprint);
      const source = findFactoSourceDocument(sourceDocuments, data);
      const receivable = source && String(data.direction) === "receipt" ? receivableBySource.get(String(source.id)) : null;
      const payable = source && String(data.direction) === "payment" ? payableBySource.get(String(source.id)) : null;
      const institution = optionalText(data.expected_institution, 80);
      if (institution && !expectedAccounts.has(institution)) {
        expectedAccounts.set(institution, await expectedBankAccount(rest, entityId, institution));
      }
      const expectedAccount = institution ? expectedAccounts.get(institution) || null : null;
      if (source) linked += 1;
      else unmatched += 1;
      paymentRows.push({
        entity_id: entityId,
        source_document_id: source?.id || null,
        receivable_id: receivable?.id || null,
        payable_id: payable?.id || null,
        import_batch_id: batchId,
        source_row_id: row.id,
        expected_bank_account_id: expectedAccount?.id || null,
        event_date: data.event_date,
        event_time: data.event_time || null,
        direction: data.direction,
        document_type: data.document_type || null,
        document_number: data.document_number || null,
        payment_method: data.payment_method || null,
        responsible: data.responsible || null,
        amount_clp: numeric(data.amount_clp),
        signed_amount_clp: numeric(data.signed_amount_clp),
        source_profile: profileName,
        fingerprint,
        matching_status: source ? "linked" : "unmatched",
        metadata: { expected_institution: institution || null, evidence: "Facto Excel" },
        updated_at: new Date().toISOString(),
      });
    }
    const created = await upsertRows(rest, "accounting_payment_events", paymentRows, "entity_id,fingerprint", true);
    imported = created.length;
    duplicates += Math.max(0, paymentRows.length - created.length);
  }

  const invalid = Number(batch.error_count || 0);
  const status = invalid || unmatched ? "partial" : "imported";
  const completeOutstandingPortfolio = String(batch.source_type) === "COLLECTIONS"
    && String(batch.import_profile) === "facto_unpaid_documents"
    && batchSummary.portfolio_complete === true
    && batchSummary.allow_absent_closure !== false
    && invalid === 0
    && unmatched === 0;
  let portfolioSnapshot: JsonRecord | null = null;
  if (completeOutstandingPortfolio) {
    for (const [kind, ids] of [["receivables", outstandingReceivableIds], ["payables", outstandingPayableIds]] as const) {
      const rows = ids.size ? await selectAllRows(rest, `accounting_${kind}?select=reported_balance_clp&id=in.(${[...ids].join(",")})`) : [];
      const amount = rows.reduce((total, row) => total + numeric(row.reported_balance_clp), 0);
      if (rows.length !== numeric(batchSummary[`${kind}_documents`]) || Math.abs(amount - numeric(batchSummary[`${kind}_total_clp`])) > 0.5) {
        throw new HttpError(409, `El detalle ${kind === "payables" ? "por pagar" : "por cobrar"} no cuadra con el Excel. No se cerraron documentos ausentes.`);
      }
    }
    // The existing snapshot RPC must not turn protected or non-debt documents
    // into paid invoices merely because they are absent from an unpaid report.
    const preserveIds = (targets: JsonRecord[]) => batchSummary.source_format !== verifiedUnpaidFormat ? [] : targets.filter(target => {
      const source = sourceDocuments.find(source => source.id === target.source_document_id);
      return ["voided", "written_off"].includes(String(target.status)) || source?.status === "voided"
        || String(source?.document_type || "").endsWith("_credit_note")
        || isFactoDispatchGuide(source?.document_type, asObject(source?.raw_payload).document_type_label);
    }).map(target => String(target.id));
    const closed = asObject(await rpc(rest, "accounting_apply_facto_outstanding_snapshot", {
      p_entity_id: entityId,
      p_batch_id: batchId,
      p_as_of: portfolioAsOf,
      p_receivable_ids: [...new Set([...outstandingReceivableIds, ...preserveIds(receivables)])],
      p_payable_ids: [...new Set([...outstandingPayableIds, ...preserveIds(payables)])],
    }));
    const published = batchSummary.receivables_complete === false || numeric(batchSummary.receivables_documents) === 0 ? {} : await publishFactoExcelReceivablesSnapshot(
      rest,
      entityId,
      batch,
      profile.id,
      portfolioAsOf,
      [...outstandingReceivableIds],
      sourceDocuments,
    );
    portfolioSnapshot = { ...closed, ...published, payables_documents: outstandingPayableIds.size, payables_total_clp: batchSummary.payables_total_clp };
  }
  const finalSummary = {
    ...batchSummary,
    imported,
    linked,
    unmatched,
    ...(checks ? { receivable_links_pending: checkReceivableLinksPending } : {}),
    duplicates,
    adjustment_documents: adjustmentDocuments,
    informational_documents: informationalDocuments,
    portfolio_snapshot: portfolioSnapshot,
    confirmed_at: new Date().toISOString(),
  };
  await patchRows(rest, "accounting_import_batches", `id=eq.${batchId}`, {
    status,
    new_count: imported,
    duplicate_count: Number(batch.duplicate_count || 0) + duplicates,
    summary: finalSummary,
    updated_at: new Date().toISOString(),
  });
  if (duplicateImportRowIds.length) {
    await patchRows(rest, "accounting_import_rows", `id=in.(${duplicateImportRowIds.join(",")})`, { status: "duplicate" });
  }
  if (String(batch.source_type) === "COLLECTIONS") {
    if (processedImportRowIds.length) {
      await patchRows(rest, "accounting_import_rows", `id=in.(${processedImportRowIds.join(",")})`, { status: "imported" });
    }
  } else {
    await patchRows(rest, "accounting_import_rows", `batch_id=eq.${batchId}&status=eq.new`, { status: "imported" });
  }
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: "facto_excel.confirmed",
    entity_type: "import_batch",
    entity_id_text: batchId,
    correlation_id: requestIdToUuid(requestId),
    new_value: { source_type: batch.source_type, import_profile: batch.import_profile, imported, linked, unmatched, duplicates, invalid, adjustment_documents: adjustmentDocuments, portfolio_snapshot: portfolioSnapshot },
  }]);
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return { imported, linked, unmatched, duplicates, invalid, status, summary: finalSummary, portfolioSnapshot };
}

async function publishFactoExcelReceivablesSnapshot(
  rest: RestClient,
  entityId: string,
  batch: JsonRecord,
  actorId: string,
  asOf: string,
  receivableIds: string[],
  sourceDocuments: JsonRecord[],
) {
  const summary = asObject(batch.summary);
  const rows = receivableIds.length
    ? await selectAllRows(rest, `accounting_receivables?select=*&id=in.(${receivableIds.join(",")})`)
    : [];
  const openRows = rows.filter((row) => numeric(row.reported_balance_clp ?? row.balance_clp) > 0.5);
  const expectedDocuments = Math.trunc(numeric(summary.receivables_documents));
  const expectedAmount = numeric(summary.receivables_total_clp);
  const amountClp = openRows.reduce((sum, row) => sum + numeric(row.reported_balance_clp ?? row.balance_clp), 0);
  if (rows.length !== expectedDocuments || Math.abs(amountClp - expectedAmount) > 0.5) {
    throw new HttpError(409, "El detalle de cuentas por cobrar no cuadra con el total del Excel Facto.");
  }

  const sourceById = new Map(sourceDocuments.map((row) => [String(row.id), row]));
  const asOfTime = Date.parse(`${asOf}T00:00:00Z`);
  const next30 = Number.isFinite(asOfTime) ? new Date(asOfTime + 30 * 86400000).toISOString().slice(0, 10) : asOf;
  const details = openRows
    .map((row) => {
      const source = sourceById.get(String(row.source_document_id)) || {};
      const dueOn = String(row.due_on || "");
      const overdue = Boolean(dueOn && dueOn < asOf);
      return {
        document_id: source.external_id || row.source_document_id,
        document_number: row.document_number,
        document_type: source.document_type || "sales_invoice",
        customer: row.customer_name,
        tax_id: row.customer_tax_id,
        issued_on: row.issued_on,
        due_on: row.due_on,
        original_amount: numeric(row.original_amount_clp),
        observed_amount: numeric(row.reported_balance_clp ?? row.balance_clp),
        reported_paid_amount: numeric(row.reported_paid_amount_clp),
        currency: row.currency || "CLP",
        days_overdue: overdue ? Math.max(0, daysBetween(asOf, dueOn)) : 0,
        balance_source: "facto_excel",
      };
    })
    .sort((left, right) => String(left.issued_on || "").localeCompare(String(right.issued_on || "")) || String(left.document_number || "").localeCompare(String(right.document_number || "")));
  const customerMap = new Map<string, { name: string; tax_id: string | null; amount: number; overdue: number; due_next_30: number; documents: number; max_days_overdue: number; folios: string[] }>();
  for (const detail of details) {
    const key = `${normalizeTaxForMatch(detail.tax_id)}|${normalizeText(detail.customer)}`;
    const customer = customerMap.get(key) || {
      name: String(detail.customer || "Cliente no identificado"),
      tax_id: detail.tax_id ? String(detail.tax_id) : null,
      amount: 0,
      overdue: 0,
      due_next_30: 0,
      documents: 0,
      max_days_overdue: 0,
      folios: [],
    };
    customer.amount += detail.observed_amount;
    customer.documents += 1;
    customer.folios.push(String(detail.document_number || ""));
    if (detail.due_on && String(detail.due_on) < asOf) customer.overdue += detail.observed_amount;
    if (detail.due_on && String(detail.due_on) >= asOf && String(detail.due_on) <= next30) customer.due_next_30 += detail.observed_amount;
    customer.max_days_overdue = Math.max(customer.max_days_overdue, detail.days_overdue);
    customerMap.set(key, customer);
  }
  const overdueDetails = details.filter((detail) => detail.due_on && String(detail.due_on) < asOf);
  const collections = {
    mode: "facto_excel",
    source: `Excel Facto respaldado: ${String(batch.file_name || batch.id)}`,
    authoritative: true,
    receivables_available: true,
    portfolio_complete: true,
    payments_available: false,
    as_of: asOf,
    coverage_from: summary.coverage_from || `${asOf.slice(0, 4)}-01-01`,
    reviewed_documents: expectedDocuments,
    observed_amount: amountClp,
    overdue_amount: overdueDetails.reduce((sum, detail) => sum + detail.observed_amount, 0),
    due_next_30: details.filter((detail) => detail.due_on && String(detail.due_on) >= asOf && String(detail.due_on) <= next30).reduce((sum, detail) => sum + detail.observed_amount, 0),
    documents: details.length,
    overdue_documents: overdueDetails.length,
    payments_registered: 0,
    payment_count: 0,
    classification_status: "complete",
    unclassified_documents: 0,
    aging: [],
    customers: [...customerMap.values()].sort((left, right) => right.amount - left.amount),
    payments_by_month: [],
    documents_detail: details,
    source_batch_id: batch.id,
    evidence_observed_at: batch.created_at,
    source_file_sha256: summary.evidence_sha256 || batch.file_hash,
    disclaimer: "Cartera completa respaldada por Excel Facto; no representa conciliación bancaria ni asiento contable.",
  };
  const latest = (await selectRows(rest, "integration_records?select=id,payload,external_id&provider=eq.facto&resource=eq.financial_snapshots&order=updated_at.desc&limit=1"))[0];
  const financialPayload = { ...asObject(latest?.payload), receivables_available: true, collections };
  const recordData = {
    payload: financialPayload,
    payload_hash: await sha256Text(JSON.stringify(financialPayload)),
    observed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const record = latest
    ? (await patchRows(rest, "integration_records", `id=eq.${latest.id}`, recordData))[0]
    : (await insertRows(rest, "integration_records", [{
      provider: "facto",
      resource: "financial_snapshots",
      external_id: `facto-financial-${entityId}`,
      ...recordData,
    }]))[0];
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: actorId,
    action: "facto.receivables_excel_snapshot_published",
    entity_type: "integration_record",
    entity_id_text: String(record?.id || latest?.id || ""),
    reason: "El Excel Facto completo y cuadrado reemplazó únicamente la foto operativa de cuentas por cobrar.",
    new_value: {
      batch_id: batch.id,
      file_name: batch.file_name,
      as_of: asOf,
      documents: details.length,
      amount_clp: amountClp,
      evidence_sha256: summary.evidence_sha256 || batch.file_hash,
    },
  }]);
  return {
    published: true,
    integration_record_id: record?.id || latest?.id || null,
    receivables_documents: details.length,
    receivables_total_clp: amountClp,
  };
}

async function consolidateFactoCheckRows(
  rest: RestClient,
  entityId: string,
  batchId: string,
  importRows: JsonRecord[],
  sourceDocuments: JsonRecord[],
  receivables: JsonRecord[],
  reportedAt?: string,
) {
  const receivableBySource = new Map(receivables.map((row) => [String(row.source_document_id), row]));
  const grouped = new Map<string, JsonRecord[]>();
  for (const row of importRows) {
    const data = asObject(row.normalized_data);
    const key = physicalCheckBusinessKey(data);
    if (!key) continue;
    grouped.set(key, [...(grouped.get(key) || []), row]);
  }
  const existingChecks = await selectAllRows(rest, `accounting_checks?select=*,receipts:accounting_receivable_allocations(id,receivable_id,status,amount_clp,entry:accounting_journal_entries(status))&entity_id=eq.${entityId}`);
  const supplements = new Map<string, JsonRecord>();
  // Validate the whole workbook before changing a cheque, including retry/stale-report conflicts.
  const matchedChecks = new Map<string, JsonRecord | undefined>();
  const usedCheckIds = new Set<string>();
  const reportedIdentities = new Set<string>();
  for (const [key, rows] of grouped) {
    const data = asObject(rows[0].normalized_data);
    const identity = physicalCheckBusinessKey({ ...data, due_on: null, facto_collected_on: null });
    if (reportedIdentities.has(identity)) throw new HttpError(409, `El cheque ${data.check_number} tiene fechas de cobro contradictorias en el archivo.`);
    reportedIdentities.add(identity);
    const check = findExistingFactoCheck(existingChecks, data);
    const amount = rows.reduce((sum, row) => sum + numeric(asObject(row.normalized_data).amount_clp), 0);
    if (check && asObject(check.metadata).verified_split) {
      const extra = verifiedCheckSupplement(check, data);
      const receipts = Array.isArray(check.receipts) ? check.receipts.map(asObject) : [];
      const allocations = asObject(check.metadata).allocations;
      if (!extra || rows.length !== 1 || check.status !== "portfolio" || check.bank_evidence_status !== "pending"
        || check.source_business_key !== key || !Array.isArray(allocations) || receipts.length !== 2
        || allocations.map(asObject).some(a => !receipts.some(r => r.status === "confirmed" && asObject(r.entry).status === "posted"
          && r.receivable_id === a.receivable_id && numeric(r.amount_clp) === numeric(a.amount_clp))
          || receivableBySource.get(String(a.source_document_id))?.id !== a.receivable_id))
        throw new HttpError(409, `La distribución verificada del cheque ${check.check_number} requiere revisión. No se modificó la cartera.`);
      supplements.set(key, extra);
    }
    if (check && Array.isArray(check.receipts) && check.receipts.length) {
      if (asObject(check.metadata).legacy_reconciliation) {
        if (check.source_status !== data.source_status || check.facto_collected_on !== dateValue(data.due_on))
          throw new HttpError(409, "El estado o la fecha difieren de la conciliación histórica. Revisa el cheque antes de importar.");
      }
      const allocations = asObject(check.metadata).allocations;
      const previous = Array.isArray(allocations) ? allocations.map(asObject).filter(a => a !== supplements.get(key)) : [];
      const changed = previous.length !== rows.length || rows.some((row) => {
        const item = asObject(row.normalized_data);
        const source = findFactoSourceDocument(sourceDocuments, { direction: "sale", document_type: "sales_invoice",
          document_number: item.source_document_number, counterpart_tax_id: item.customer_tax_id });
        const prior = previous.findIndex(a => source?.id && (a.source_document_id === source.id ||
          (!a.source_document_id && asObject(check.metadata).legacy_reconciliation && a.receivable_id &&
           a.receivable_id === receivableBySource.get(String(source.id))?.id)) &&
          String(a.source_document_number) === String(item.source_document_number) && numeric(a.amount_clp) === numeric(item.amount_clp));
        if (prior < 0) return true;
        previous.splice(prior, 1);
        return false;
      });
      if (changed || amount + numeric(supplements.get(key)?.amount_clp) !== numeric(check.amount_clp))
        throw new HttpError(409, `El cheque ${check.check_number} ya tiene una aplicación contable. Revisa el importe y las facturas antes de actualizarlo.`);
    }
    if (check && usedCheckIds.has(String(check.id))) throw new HttpError(409, `El cheque ${data.check_number} aparece con identidades o fechas contradictorias.`);
    if (new Set(rows.map((row) => normalizeText(asObject(row.normalized_data).source_status))).size > 1) throw new HttpError(409, `El cheque ${data.check_number} tiene estados contradictorios en el archivo.`);
    if (check && (check.bank_evidence_status === "matched" || ["collected", "voided", "protested"].includes(String(check.status))) && Math.abs(numeric(check.amount_clp) - amount) > 0.5) {
      throw new HttpError(409, `El cheque ${data.check_number} tiene un monto distinto al confirmado en el CRM. Requiere revisión antes de importar.`);
    }
    if (check && reportedAt && check.import_batch_id !== batchId && String(asObject(check.metadata).facto_reported_at || "") > reportedAt) {
      throw new HttpError(409, "Hay cheques actualizados después de esta previsualización. Carga un reporte actualizado.");
    }
    matchedChecks.set(key, check);
    if (check) usedCheckIds.add(String(check.id));
  }
  const settlementAccount = await expectedBankAccount(rest, entityId, "BancoEstado");
  let linkedAllocations = 0;
  let unmatchedAllocations = 0;
  let receivableLinksPending = 0;
  let consolidatedChecks = 0;

  for (const [sourceBusinessKey, rows] of grouped) {
    const firstRow = rows[0];
    const firstData = asObject(firstRow.normalized_data);
    const sourceRowIds = rows.map((row) => String(row.id));
    const allocations: JsonRecord[] = rows.map((row) => {
      const data = asObject(row.normalized_data);
      const source = findFactoSourceDocument(sourceDocuments, {
        direction: "sale",
        document_type: "sales_invoice",
        document_number: data.source_document_number,
        counterpart_tax_id: data.customer_tax_id,
      });
      const receivable = source ? receivableBySource.get(String(source.id)) : null;
      if (source) linkedAllocations += 1;
      else unmatchedAllocations += 1;
      if (source && !receivable) receivableLinksPending += 1;
      return {
        source_row_id: row.id,
        source_document_id: source?.id || null,
        source_document_number: data.source_document_number || null,
        customer_tax_id: data.customer_tax_id || null,
        receivable_id: receivable?.id || null,
        amount_clp: Math.round(numeric(data.amount_clp) * 10000) / 10000,
      };
    });
    const extra = supplements.get(sourceBusinessKey);
    if (extra) allocations.push(extra);
    const amountClp = allocations.reduce((sum, allocation) => sum + numeric(allocation.amount_clp), 0);
    if (amountClp <= 0) continue;
    const receivedOn = dateValue(firstData.received_on) || dateValue(firstData.due_on);
    if (!receivedOn) continue;
    const collectedOn = dateValue(firstData.due_on);
    const factoCollected = normalizeText(firstData.source_status).includes("inactivo") && Boolean(collectedOn);
    let check = matchedChecks.get(sourceBusinessKey);
    const previousMetadata = asObject(check?.metadata);
    const protectedState = check && ["collected", "protested", "voided", "replaced"].includes(String(check.status));
    const checkPayload = {
      entity_id: entityId,
      receivable_id: check?.receivable_id || allocations.find((allocation) => allocation.receivable_id)?.receivable_id || null,
      customer_name: String(firstData.customer_name || firstData.issuer_name || "Cliente sin identificar"),
      bank_name: String(firstData.issuer_bank || "Banco emisor no informado"),
      check_number: String(firstData.check_number || ""),
      amount_clp: amountClp,
      received_on: receivedOn,
      due_on: collectedOn,
      status: check?.bank_evidence_status === "matched" ? "collected" : check && protectedState ? check.status : factoCollected || check?.status === "deposited" ? "deposited" : "portfolio",
      import_batch_id: batchId,
      source_row_id: firstRow.id,
      source_business_key: sourceBusinessKey,
      facto_collected_on: factoCollected ? collectedOn : null,
      settlement_bank_account_id: check?.settlement_bank_account_id || settlementAccount?.id || null,
      source_status: firstData.source_status || null,
      bank_evidence_status: check?.bank_evidence_status || "pending",
      notes: check?.notes
        ? String(check.notes)
        : factoCollected
        ? "Cobrado/inactivo en Facto; pendiente de confirmar el deposito en cartola BancoEstado."
        : "Cheque informado por Facto; pendiente de cobro y cartola BancoEstado.",
      metadata: {
        ...previousMetadata,
        expected_settlement_institution: "BancoEstado",
        issuer_tax_id: firstData.issuer_tax_id || null,
        customer_tax_id: firstData.customer_tax_id || null,
        detail: firstData.detail || null,
        source_row_ids: sourceRowIds,
        allocations,
        physical_check_rule: "bank+number+received_on+collected_on+customer_identity",
        ...(reportedAt ? { facto_reported_at: reportedAt } : {}),
      },
      updated_at: new Date().toISOString(),
    };
    if (check) {
      const saved = await patchRows(rest, "accounting_checks", `id=eq.${check.id}&updated_at=eq.${encodeURIComponent(String(check.updated_at))}`, checkPayload);
      if (saved.length !== 1) throw new HttpError(409, "El cheque cambió durante la importación. Revisa el informe antes de continuar.");
      check = { ...check, ...checkPayload };
    } else {
      check = (await insertRows(rest, "accounting_checks", [checkPayload]))[0];
      existingChecks.push(check);
    }
    usedCheckIds.add(String(check.id));
    consolidatedChecks += 1;
  }
  return { checks: consolidatedChecks, linkedAllocations, unmatchedAllocations, receivableLinksPending };
}

async function ensureFactoCheckOpeningReceivables(
  rest: RestClient,
  entityId: string,
  batch: JsonRecord,
  importRows: JsonRecord[],
  sourceDocuments: JsonRecord[],
  receivables: JsonRecord[],
) {
  const firstCurrentFolio = sourceDocuments
    .filter((row) => String(row.document_type || "") === "sales_invoice" && String(row.issued_on || "") >= "2026-01-01")
    .map((row) => Number(normalizeDocumentNumber(row.folio)))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((left, right) => left - right)[0];
  if (!firstCurrentFolio) return [];

  const grouped = new Map<string, JsonRecord[]>();
  for (const row of importRows) {
    const data = asObject(row.normalized_data);
    const folio = normalizeDocumentNumber(data.source_document_number);
    const numericFolio = Number(folio);
    if (!folio || !Number.isFinite(numericFolio) || numericFolio >= firstCurrentFolio) continue;
    const existing = findFactoSourceDocument(sourceDocuments, {
      direction: "sale",
      document_type: "sales_invoice",
      document_number: folio,
      counterpart_tax_id: data.customer_tax_id,
    });
    if (existing) continue;
    const customerTaxId = normalizeTaxForMatch(data.customer_tax_id) || "SIN_RUT";
    const key = `${customerTaxId}|${folio}`;
    grouped.set(key, [...(grouped.get(key) || []), row]);
  }

  const ensured: JsonRecord[] = [];
  for (const [key, rows] of grouped) {
    const firstData = asObject(rows[0].normalized_data);
    const folio = normalizeDocumentNumber(firstData.source_document_number);
    const amountClp = rows.reduce((sum, row) => sum + numeric(asObject(row.normalized_data).amount_clp), 0);
    if (!folio || amountClp <= 0) continue;
    const sourceKey = `facto-check-opening:${key}`;
    const now = new Date().toISOString();
    const [source] = await upsertRowsSelected(rest, "accounting_source_documents", [{
      entity_id: entityId,
      source_type: "EXCEL",
      source_id: String(batch.id),
      source_key: sourceKey,
      document_type: "sales_opening_receivable",
      external_id: sourceKey,
      folio,
      counterpart_tax_id: firstData.customer_tax_id || null,
      counterpart_name: firstData.customer_name || firstData.issuer_name || "Cliente informado por Facto",
      issued_on: "2025-12-31",
      due_on: null,
      currency: "CLP",
      exchange_rate: 1,
      net_amount: 0,
      tax_amount: 0,
      exempt_amount: 0,
      total_amount: amountClp,
      total_clp: amountClp,
      status: "validated",
      data_quality: "validated",
      raw_payload: {
        evidence: "Saldo inicial respaldado por planilla de cheques Facto",
        accounting_date_basis: "2025-12-31 representa apertura; no sustituye la fecha tributaria original",
        first_current_facto_folio: firstCurrentFolio,
        import_batch_id: batch.id,
        import_row_ids: rows.map((row) => row.id),
        normalized_rows: rows.map((row) => asObject(row.normalized_data)),
      },
      observed_at: now,
      updated_at: now,
    }], "entity_id,source_type,source_key", "*");
    if (!source) throw new Error(`No se pudo conservar el saldo inicial Facto ${folio}.`);

    let receivable = receivables.find((row) => String(row.source_document_id) === String(source.id));
    if (!receivable) {
      receivable = (await insertRows(rest, "accounting_receivables", [{
        entity_id: entityId,
        source_document_id: source.id,
        customer_tax_id: firstData.customer_tax_id || null,
        customer_name: firstData.customer_name || firstData.issuer_name || "Cliente informado por Facto",
        document_number: folio,
        issued_on: "2025-12-31",
        due_on: null,
        currency: "CLP",
        exchange_rate: 1,
        original_amount: amountClp,
        original_amount_clp: amountClp,
        paid_amount_clp: 0,
        reported_paid_amount_clp: amountClp,
        reported_balance_clp: 0,
        reported_at: now,
        reported_source_batch_id: batch.id,
        status: "pending",
        notes: "Saldo inicial anterior a 2026, respaldado por cheque cobrado en Facto; fecha tributaria original no disponible en el respaldo.",
        updated_at: now,
      }]))[0];
      receivables.push(receivable);
    } else if (numeric(receivable.original_amount_clp) < amountClp - 0.005) {
      await patchRows(rest, "accounting_receivables", `id=eq.${receivable.id}`, {
        original_amount: amountClp,
        original_amount_clp: amountClp,
        reported_paid_amount_clp: amountClp,
        reported_balance_clp: 0,
        reported_at: now,
        reported_source_batch_id: batch.id,
        updated_at: now,
      });
      receivable.original_amount = amountClp;
      receivable.original_amount_clp = amountClp;
    }
    sourceDocuments.push(source);
    ensured.push({ source, receivable, amount_clp: amountClp });
  }
  return ensured;
}

async function confirmImport(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const batchId = requiredUuid(payload.batchId);
  const batch = (await selectRows(rest, `accounting_import_batches?select=*&id=eq.${batchId}&limit=1`))[0];
  if (!batch) throw new HttpError(404, "Importación no encontrada.");
  if (["COLLECTIONS", "PAYMENTS", "CHECKS"].includes(String(batch.source_type))
    || asObject(batch.summary).preview_only === true
    || asObject(batch.summary).source_format === "facto_generic_documents_v1") {
    throw new HttpError(409, "Este respaldo no es una cartola bancaria aplicable. Los listados generales Facto son solo de previsualización.");
  }
  if (batch.status === "imported") return { imported: Number(batch.new_count || 0), existing: true };
  const entityId = String(batch.entity_id);
  if (Number(batch.error_count || 0) > 0) throw new HttpError(409, "La cartola tiene errores. Corrígelos antes de aplicar sus movimientos y saldo.");
  const completeRows = await selectAllRows(rest, `accounting_import_rows?select=*&batch_id=eq.${batchId}&order=row_number.asc`);
  if (!completeRows.length || completeRows.length !== Number(batch.row_count)) throw new HttpError(409, "La cartola no contiene todas sus filas. No se actualizarán movimientos ni saldos.");
  if (completeRows.some((row) => asObject(row.normalized_data).source_format === "facto_generic_documents_v1")) {
    throw new HttpError(409, "El respaldo contiene filas Facto de solo previsualización, no movimientos bancarios.");
  }
  const rows = completeRows.filter(row => row.status === "new");
  const summary = asObject(batch.summary);
  if (batch.source_type === "MERCADO_PAGO" && (await selectRows(rest, `accounting_import_batches?select=id&entity_id=eq.${entityId}&import_profile=eq.${MP_RELEASE_PROFILE}&limit=1`)).length) {
    throw new HttpError(409, "Esta cuenta usa Liberaciones de Mercado Pago. No mezcles cartolas Excel con el flujo API sin revisar sus coincidencias.");
  }
  const batchCurrency = String(summary.currency || "CLP").toUpperCase();
  const requestedRate = numeric(payload.exchangeRate);
  if (batchCurrency !== "CLP" && requestedRate <= 0) {
    throw new HttpError(400, `Ingresa un tipo de cambio ${batchCurrency}/CLP válido para confirmar la cartola.`);
  }
  const bankAccount = await bankAccountForBatch(rest, entityId, String(batch.source_type), String(summary.account_hint || ""), String(summary.currency || "CLP"), {
    requireExisting: summary.requires_existing_account === true,
    expectedId: summary.requires_existing_account === true ? requiredUuid(summary.bank_account_id) : undefined,
  });
  const duplicateRowNumbers = await existingBankDuplicateRows(rest, entityId, bankAccount, rows.map((row) => ({
    ...asObject(row.normalized_data),
    row_number: row.row_number,
    errors: [],
  })), summary.requires_existing_account === true);
  const acceptedRows = rows.filter((row) => !duplicateRowNumbers.has(Math.trunc(numeric(row.row_number))));
  const duplicateImportRowIds = rows
    .filter((row) => duplicateRowNumbers.has(Math.trunc(numeric(row.row_number))))
    .map((row) => String(row.id));
  if (duplicateImportRowIds.length) {
    await patchRows(rest, "accounting_import_rows", `id=in.(${duplicateImportRowIds.join(",")})`, { status: "duplicate" });
  }
  const created = await upsertRows(rest, "accounting_bank_transactions", acceptedRows.map((row) => {
    const data = asObject(row.normalized_data);
    const rowCurrency = String(data.currency || batchCurrency).toUpperCase();
    const documentedRate = numeric(data.exchange_rate);
    const rate = documentedRate > 0 ? documentedRate : rowCurrency === "CLP" ? 1 : requestedRate;
    if (!Number.isFinite(rate) || rate <= 0) throw new HttpError(400, `Falta tipo de cambio para la fila ${row.row_number}.`);
    return {
      entity_id: entityId,
      bank_account_id: bankAccount.id,
      import_batch_id: batchId,
      source_row_id: row.id,
      transaction_date: data.transaction_date,
      value_date: data.value_date || null,
      description: data.description,
      reference: data.reference || null,
      operation_number: data.operation_number || null,
      debit: Number(data.debit || 0),
      credit: Number(data.credit || 0),
      amount: Number(data.amount || 0),
      balance: data.balance === null ? null : Number(data.balance),
      currency: rowCurrency,
      exchange_rate: rate,
      amount_clp: Number(data.amount || 0) * rate,
      fingerprint: row.fingerprint,
      metadata: {
        source_row: row.row_number,
        semantic_key: bankSemanticKey(data),
        source_file_name: batch.file_name,
        import_profile: batch.import_profile,
      },
    };
  }), "bank_account_id,fingerprint", true);
  const duplicateCount = numeric(batch.duplicate_count) + duplicateImportRowIds.length + Math.max(acceptedRows.length - created.length, 0);
  const statementClosing = statementClosingBalance(completeRows.map((row): JsonRecord => ({ ...asObject(row.normalized_data), row_number: row.row_number })));
  const statementBalance = statementClosing.closing;
  const confirmedAt = new Date().toISOString();
  await patchRows(rest, "accounting_import_batches", `id=eq.${batchId}`, {
    status: "imported",
    new_count: created.length,
    duplicate_count: duplicateCount,
    summary: { ...summary, confirmed_new_count: created.length, confirmed_duplicate_count: duplicateCount,
      confirmed_at: confirmedAt, bank_account_id: bankAccount.id,
      statement_balance_warning: statementClosing.warning,
      ...(statementBalance ? { statement_balance: {
        version: 2, order: statementClosing.order,
        transaction_date: statementBalance.transaction_date, balance: Number(statementBalance.balance), row_number: statementBalance.row_number,
        currency: batchCurrency, exchange_rate: batchCurrency === "CLP" ? 1 : requestedRate,
      } } : {}),
    },
    updated_at: confirmedAt,
  });
  if (acceptedRows.length) {
    await patchRows(rest, "accounting_import_rows", `batch_id=eq.${batchId}&status=eq.new`, { status: "imported" });
  }
  const posting = await postImportedBankFlow(rest, profile, entityId, created);
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId, actor_id: profile.id, action: "bank_import.confirmed", entity_type: "import_batch",
    entity_id_text: batchId,
    new_value: {
      imported: created.length,
      duplicates: duplicateCount,
      bank_account_id: bankAccount.id,
      currency: batchCurrency,
      exchange_rate: batchCurrency === "CLP" ? 1 : requestedRate,
      posting,
    },
  }]);
  const importedDates = created
    .map((row) => String(row.transaction_date || ""))
    .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value))
    .sort();
  const automaticReconciliation = payload.autoReconcileExact === true
    && rolePermissions[profile.role].has("reconcile")
    && importedDates.length
    ? await runExactReconciliations(rest, profile, {
      entityId,
      from: importedDates[0],
      to: importedDates[importedDates.length - 1],
    })
    : null;
  const reconciliationPosting = automaticReconciliation && created.length
    ? await postPendingReconciliationsForTransactions(rest, profile, entityId, created.map((row) => String(row.id)))
    : { posted: 0, errors: [] };
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return { imported: created.length, duplicates: duplicateCount, bankAccount, posting, automaticReconciliation, reconciliationPosting };
}

async function postingContext(rest: RestClient, entityId: string) {
  const [accounts, periods, bankAccounts] = await Promise.all([
    selectAllRows(rest, `accounting_accounts?select=id,classification&entity_id=eq.${entityId}&active=eq.true&allows_posting=eq.true`),
    selectAllRows(rest, `accounting_periods?select=id,starts_on,ends_on,status&entity_id=eq.${entityId}&status=neq.closed`),
    selectAllRows(rest, `accounting_bank_accounts?select=id,ledger_account_id&entity_id=eq.${entityId}`),
  ]);
  return {
    accounts: new Map(accounts.map((account) => [String(account.classification), String(account.id)])),
    periods,
    bankLedgerById: new Map(bankAccounts.map((account) => [String(account.id), String(account.ledger_account_id)])),
  };
}

async function postImportedBankFlow(rest: RestClient, profile: Profile, entityId: string, transactions: JsonRecord[]) {
  if (!transactions.length) return { bankEntries: 0, payrollEntries: 0, balanceAdjustments: 0, errors: [] };
  const context = await postingContext(rest, entityId);
  const existing = await selectAllRows(rest, `accounting_journal_entries?select=idempotency_key&entity_id=eq.${entityId}&status=in.(posted,reversed)`);
  const keys = new Set(existing.map((entry) => String(entry.idempotency_key || "")));
  let bankEntries = 0;
  let payrollEntries = 0;
  const errors: JsonRecord[] = [];
  for (const transaction of transactions) {
    try {
      const bankKey = `bank-transaction:${transaction.id}`;
      if (!keys.has(bankKey)) {
        await postBankTransaction(rest, profile, transaction, Math.abs(numeric(transaction.amount_clp)), context.periods, context.bankLedgerById, context.accounts);
        keys.add(bankKey);
        bankEntries += 1;
      }
      const employee = isAutomaticKnownEmployeePayroll(transaction)
        ? identifyPayrollEmployee(transaction.description)
        : null;
      if (employee && !protectedPayrollClassification(asObject(transaction.metadata))) {
        const result = await classifyPayrollTransaction(rest, profile, {
          transactionId: transaction.id,
          employeeKey: employee.key,
          automation: "known_employee",
          note: `Regla gerencial aprobada: transferencia identificada por RUT y nombre como remuneración de ${employee.name}.`,
        });
        if (!result.existing) payrollEntries += 1;
      }
    } catch (error) {
      errors.push({ transactionId: transaction.id, error: error instanceof Error ? error.message : "Error inesperado." });
    }
  }
  const balanceAdjustments = errors.length
    ? 0
    : await postBankBalanceAdjustments(rest, profile, entityId, transactions, context.periods, context.bankLedgerById, context.accounts);
  return { bankEntries, payrollEntries, balanceAdjustments, errors };
}

function isAutomaticKnownEmployeePayroll(transaction: JsonRecord) {
  const amount = Math.abs(numeric(transaction.amount_clp));
  return numeric(transaction.amount_clp) < 0
    && amount > 0
    && amount <= 2000000
    && Boolean(identifyPayrollEmployee(transaction.description));
}

async function postPendingReconciliationsForTransactions(rest: RestClient, profile: Profile, entityId: string, transactionIds: string[]) {
  if (!transactionIds.length) return { posted: 0, errors: [] };
  const context = await postingContext(rest, entityId);
  const [reconciliations, entries] = await Promise.all([
    selectAllRows(rest, `accounting_reconciliations?select=*,accounting_bank_transactions!inner(*)&entity_id=eq.${entityId}&status=eq.confirmed&bank_transaction_id=in.(${transactionIds.join(",")})`),
    selectAllRows(rest, `accounting_journal_entries?select=idempotency_key&entity_id=eq.${entityId}&status=in.(posted,reversed)`),
  ]);
  const keys = new Set(entries.map((entry) => String(entry.idempotency_key || "")));
  let posted = 0;
  const errors: JsonRecord[] = [];
  for (const reconciliation of reconciliations) {
    const key = `bank-reconciliation:${reconciliation.id}`;
    if (keys.has(key)) continue;
    try {
      await postConfirmedReconciliation(rest, profile, reconciliation, context.periods, context.bankLedgerById, context.accounts);
      keys.add(key);
      posted += 1;
    } catch (error) {
      errors.push({ reconciliationId: reconciliation.id, error: error instanceof Error ? error.message : "Error inesperado." });
    }
  }
  return { posted, errors };
}

async function proposeReconciliation(rest: RestClient, payload: JsonRecord) {
  const transactionId = requiredUuid(payload.transactionId);
  const transaction = (await selectRows(rest, `accounting_bank_transactions?select=*&id=eq.${transactionId}&limit=1`))[0];
  if (!transaction) throw new HttpError(404, "Movimiento bancario no encontrado.");
  if (transaction.reconciliation_status === "ignored") throw new HttpError(409, "Movimiento excluido de conciliación. Actualiza la cartola.");
  const entityId = String(transaction.entity_id);
  const incoming = Number(transaction.amount_clp) > 0;
  const previousReconciliations = await selectRows(
    rest,
    `accounting_reconciliations?select=matched_amount_clp&bank_transaction_id=eq.${transactionId}&status=eq.confirmed&limit=1000`,
  );
  const allocatedAmount = previousReconciliations.reduce((sum, row) => sum + numeric(row.matched_amount_clp), 0);
  const transactionAmount = Math.abs(Number(transaction.amount_clp));
  const remainingAmount = Math.max(transactionAmount - allocatedAmount, 0);
  if (remainingAmount <= 0.5) {
    return { transaction, allocatedAmount, remainingAmount: 0, candidates: [], suggestedPlan: null };
  }
  const candidates = await selectRows(rest, incoming
    ? `accounting_receivables?select=*&entity_id=eq.${entityId}&status=in.(pending,partial,overdue,collections)&limit=1000`
    : `accounting_payables?select=*&entity_id=eq.${entityId}&status=in.(pending,partial,overdue)&limit=1000`);
  const documents: Array<ReconciliationDocumentInput<JsonRecord>> = candidates.map((candidate) => ({
    targetType: incoming ? "receivable" : "payable",
    targetId: String(candidate.id),
    counterpartyName: String(candidate.customer_name || candidate.supplier_name || ""),
    counterpartyTaxId: String(candidate.customer_tax_id || candidate.supplier_tax_id || ""),
    documentNumber: String(candidate.document_number || ""),
    issuedOn: String(candidate.issued_on || ""),
    dueOn: candidate.due_on ? String(candidate.due_on) : null,
    balanceClp: numeric(candidate.balance_clp),
    raw: candidate,
  }));
  const ranked = rankReconciliationCandidates({
    amountClp: transactionAmount,
    transactionDate: String(transaction.transaction_date || ""),
    description: String(transaction.description || ""),
    reference: transaction.reference ? String(transaction.reference) : null,
    operationNumber: transaction.operation_number ? String(transaction.operation_number) : null,
  }, documents, remainingAmount);
  const suggestedPlan = buildSuggestedAllocationPlan(ranked, remainingAmount);
  return {
    transaction,
    allocatedAmount,
    remainingAmount,
    suggestedPlan,
    candidates: ranked.map((item) => ({
      targetType: item.targetType,
      targetId: item.targetId,
      candidate: item.document.raw,
      score: item.score,
      confidence: item.confidence,
      suggestedAmount: item.suggestedAmount,
      evidence: item.evidence,
      dateDifferenceDays: item.dateDifferenceDays,
      signals: item.signals,
    })),
  };
}

async function confirmReconciliation(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const transactionId = requiredUuid(payload.transactionId);
  const links = Array.isArray(payload.links) ? payload.links.map(asObject) : [];
  if (!links.length) throw new HttpError(400, "Selecciona al menos un documento para conciliar.");
  const transaction = (await selectRows(rest, `accounting_bank_transactions?select=*&id=eq.${transactionId}&limit=1`))[0];
  if (!transaction) throw new HttpError(404, "Movimiento bancario no encontrado.");
  if (transaction.reconciliation_status === "ignored") throw new HttpError(409, "Movimiento excluido de conciliación. Actualiza la cartola.");
  const entityId = String(transaction.entity_id);
  const transactionAmount = Math.abs(Number(transaction.amount_clp));
  const expectedTargetType = Number(transaction.amount_clp) > 0 ? "receivable" : "payable";
  const combined = new Map<string, { targetType: string; targetId: string; amount: number }>();
  for (const link of links) {
    const targetType = String(link.targetType);
    if (targetType !== expectedTargetType) throw new HttpError(400, "El tipo de documento no corresponde a la dirección del movimiento bancario.");
    const targetId = requiredUuid(link.targetId);
    const key = `${targetType}:${targetId}`;
    const current = combined.get(key);
    combined.set(key, { targetType, targetId, amount: (current?.amount || 0) + positiveNumber(link.amount) });
  }
  const allocations = [...combined.values()];
  const total = allocations.reduce((sum, link) => sum + link.amount, 0);
  const previousReconciliations = await selectRows(
    rest,
    `accounting_reconciliations?select=matched_amount_clp&bank_transaction_id=eq.${transactionId}&status=eq.confirmed&limit=1000`,
  );
  const previouslyAllocated = previousReconciliations.reduce((sum, row) => sum + numeric(row.matched_amount_clp), 0);
  const availableAmount = Math.max(transactionAmount - previouslyAllocated, 0);
  if (availableAmount <= 0.5) throw new HttpError(409, "El movimiento bancario ya está completamente conciliado.");
  if (total > availableAmount + 0.5) throw new HttpError(400, "La asignación supera el saldo disponible del movimiento bancario.");

  const targetIds = allocations.map((link) => link.targetId);
  const documentTable = expectedTargetType === "receivable" ? "accounting_receivables" : "accounting_payables";
  const targetFields = "id,original_amount_clp,paid_amount_clp,balance_clp,status" +
    (expectedTargetType === "receivable" ? ",reported_source_batch_id,source_document_id,reported_balance_clp,reported_paid_amount_clp,currency,customer_tax_id" : "");
  const documents = await selectRows(rest, `${documentTable}?select=${targetFields}&entity_id=eq.${entityId}&id=in.(${targetIds.join(",")})&limit=1000`);
  if (expectedTargetType === "receivable" && /dep[oó]sito.*(document|cheque)/i.test(String(transaction.description))) {
    const checks = await selectAllRows(rest, `accounting_checks?select=receivable_id,metadata&entity_id=eq.${entityId}&settlement_bank_account_id=eq.${transaction.bank_account_id}&amount_clp=eq.${transactionAmount}&status=in.(portfolio,deposited)&bank_evidence_status=eq.pending&import_batch_id=not.is.null&order=id.asc`);
    if (checks.some(check => {
      const parts = asObject(check.metadata).allocations;
      return documents.some(doc => doc.id === check.receivable_id || (Array.isArray(parts) &&
        parts.some(part => asObject(part).source_document_id === doc.source_document_id)));
    })) throw new HttpError(409, "La factura tiene un cheque por este monto. Revisa el depósito desde Cheques para evitar un segundo abono.");
  }
  if (expectedTargetType === "receivable" && documents.some(d => d.status === "paid")) {
    const [document] = documents;
    const control = await readReceivablesControl(rest, entityId);
    if (payload.automation === "exact" || allocations.length !== 1 || previouslyAllocated !== 0 || total !== transactionAmount
      || document.currency !== "CLP" || Number(document.original_amount_clp) !== total || Number(document.paid_amount_clp) !== 0
      || document.reported_balance_clp == null || Number(document.reported_balance_clp) !== 0 || Number(document.reported_paid_amount_clp) !== total
      || !document.reported_source_batch_id || !control.compared || String(transaction.transaction_date) > control.compared.cutoff
      || control.compared?.batchId !== document.reported_source_batch_id
      || !control.issues.some(i => i.kind === "candidate" && i.id === document.source_document_id && i.amount === total && i.transactionId === transactionId)) {
      throw new HttpError(409, "El cobro informado requiere un vínculo individual vigente, sin cheques, notas ni ajustes previos.");
    }
  }
  const documentMap = new Map(documents.map((document) => [String(document.id), document]));
  for (const allocation of allocations) {
    const document = documentMap.get(allocation.targetId);
    if (!document) throw new HttpError(404, "Uno de los documentos de conciliación no existe.");
    const balance = numeric(document.balance_clp);
    if (allocation.amount > balance + 0.5) throw new HttpError(400, "Una asignación supera el saldo pendiente del documento.");
  }

  const automaticExact = payload.automation === "exact";
  const reconciliation = (await insertRows(rest, "accounting_reconciliations", [{
    entity_id: entityId,
    bank_transaction_id: transactionId,
    status: "confirmed",
    confidence: automaticExact ? "exact" : "manual",
    score: automaticExact ? 1 : null,
    matched_amount_clp: total,
    explanation: optionalText(payload.note, 500) || (automaticExact
      ? "Conciliación automática exacta revalidada por monto e identidad documental."
      : "Conciliación confirmada por usuario."),
    confirmed_by: profile.id,
    confirmed_at: new Date().toISOString(),
  }]))[0];
  await insertRows(rest, "accounting_reconciliation_links", allocations.map((link) => ({
    reconciliation_id: reconciliation.id,
    target_type: link.targetType,
    target_id: link.targetId,
    allocated_amount_clp: link.amount,
  })));
  for (const link of allocations) {
    const receivable = link.targetType === "receivable";
    const table = receivable ? "accounting_receivables" : "accounting_payables";
    const allocationTable = receivable ? "accounting_receivable_allocations" : "accounting_payable_allocations";
    const document = documentMap.get(link.targetId)!;
    const paid = Number(document.paid_amount_clp || 0) + link.amount;
    const original = Number(document.original_amount_clp || 0);
    await patchRows(rest, table, `id=eq.${link.targetId}`, { paid_amount_clp: paid, status: paid >= original - 0.5 ? "paid" : "partial", updated_at: new Date().toISOString() });
    await insertRows(rest, allocationTable, [{
      [receivable ? "receivable_id" : "payable_id"]: link.targetId,
      bank_transaction_id: transactionId,
      amount_clp: link.amount,
      allocated_on: transaction.transaction_date,
      status: "confirmed",
      created_by: profile.id,
    }]);
  }
  const allocatedAmount = previouslyAllocated + total;
  await patchRows(rest, "accounting_bank_transactions", `id=eq.${transactionId}`, { reconciliation_status: allocatedAmount >= transactionAmount - 0.5 ? "matched" : "partial", updated_at: new Date().toISOString() });
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId, actor_id: profile.id, action: "reconciliation.confirmed",
    entity_type: "bank_transaction", entity_id_text: transactionId,
    new_value: {
      reconciliation_id: reconciliation.id,
      total,
      previously_allocated: previouslyAllocated,
      allocated_amount: allocatedAmount,
      links: allocations,
      automation: automaticExact ? "exact" : "manual",
    },
  }]);
  return { reconciliation, matched: total, allocated: allocatedAmount, remaining: Math.max(transactionAmount - allocatedAmount, 0) };
}

async function classifyPayrollTransaction(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const transactionId = requiredUuid(payload.transactionId);
  const requestedEmployeeKey = requiredText(payload.employeeKey, 20);
  const automaticKnownEmployee = payload.automation === "known_employee";
  const payrollEntryKey = automaticKnownEmployee ? `bank-payroll-known-employee:${transactionId}` : `bank-payroll-manual:${transactionId}`;
  const transaction = (await selectRows(rest,
    `accounting_bank_transactions?select=*&id=eq.${transactionId}&limit=1`,
  ))[0];
  if (!transaction) throw new HttpError(404, "Movimiento bancario no encontrado.");
  if (numeric(transaction.amount_clp) >= 0) {
    throw new HttpError(409, "Solo un egreso bancario puede clasificarse como pago de remuneración.");
  }

  const employee = identifyPayrollEmployee(transaction.description);
  if (!employee || employee.key !== requestedEmployeeKey) {
    throw new HttpError(409, "La cartola no identifica de forma verificable a Sisla Muñoz o Marco Sanhueza.");
  }
  const entityId = String(transaction.entity_id);
  const metadata = asObject(transaction.metadata);
  const existingPayroll = (await selectRows(rest,
    `accounting_journal_entries?select=id,status&entity_id=eq.${entityId}&idempotency_key=eq.${encodeURIComponent(payrollEntryKey)}&limit=1`,
  ))[0];
  if (existingPayroll) {
    return {
      transactionId,
      employee,
      amountClp: Math.round(Math.abs(numeric(transaction.amount_clp)) * 10000) / 10000,
      payrollPayableClp: numeric(metadata.payroll_payable_clp),
      payrollExpenseClp: numeric(metadata.payroll_expense_clp),
      entryId: String(existingPayroll.id),
      existing: true,
    };
  }
  if (String(transaction.reconciliation_status || "") !== "unmatched") {
    throw new HttpError(409, "El movimiento debe estar completamente pendiente para asignarlo a remuneraciones.");
  }
  const protectedClassification = protectedPayrollClassification(metadata);
  if (protectedClassification) throw new HttpError(409, protectedClassification.message);

  const amount = Math.round(Math.abs(numeric(transaction.amount_clp)) * 10000) / 10000;
  if (amount <= 0.005) throw new HttpError(400, "El egreso no tiene un monto válido para remuneraciones.");
  const sameDayTransactions = await selectRows(rest,
    `accounting_bank_transactions?select=id,description,amount_clp,reconciliation_status,metadata&entity_id=eq.${entityId}&transaction_date=eq.${transaction.transaction_date}&amount_clp=eq.${numeric(transaction.amount_clp)}&id=neq.${transactionId}&limit=100`,
  );
  const postedDuplicate = sameDayTransactions.find((candidate) => {
    const candidateEmployee = identifyPayrollEmployee(candidate.description);
    const candidateMetadata = asObject(candidate.metadata);
    return candidateEmployee?.key === employee.key
      && String(candidate.reconciliation_status || "") === "matched"
      && String(candidateMetadata.verified_classification || "") === `salary_${employee.key}`;
  });
  if (postedDuplicate) {
    throw new HttpError(409, "Posible movimiento duplicado: ya existe una transferencia igual del mismo día contabilizada como sueldo.");
  }
  const previousReconciliations = await selectRows(rest,
    `accounting_reconciliations?select=matched_amount_clp&bank_transaction_id=eq.${transactionId}&status=eq.confirmed&limit=1000`,
  );
  if (previousReconciliations.some((row) => numeric(row.matched_amount_clp) > 0.005)) {
    throw new HttpError(409, "El egreso ya tiene asignaciones documentales y no puede reclasificarse completo como sueldo.");
  }

  const [accountRows, periods, bankAccount, stagedEntry] = await Promise.all([
    selectAllRows(rest, `accounting_accounts?select=id,classification&entity_id=eq.${entityId}&active=eq.true&allows_posting=eq.true`),
    selectAllRows(rest, `accounting_periods?select=id,starts_on,ends_on,status&entity_id=eq.${entityId}&status=neq.closed&order=starts_on.asc`),
    selectRows(rest, `accounting_bank_accounts?select=id,ledger_account_id&id=eq.${transaction.bank_account_id}&entity_id=eq.${entityId}&limit=1`),
    selectRows(rest, `accounting_journal_entries?select=id,status&entity_id=eq.${entityId}&idempotency_key=eq.${encodeURIComponent(`bank-transaction:${transactionId}`)}&limit=1`),
  ]);
  const accountByClassification = new Map(accountRows.map((account) => [String(account.classification), String(account.id)]));
  const bankLedgerById = new Map(bankAccount.map((account) => [String(account.id), String(account.ledger_account_id)]));
  if (!stagedEntry.length) {
    await postBankTransaction(rest, profile, transaction, amount, periods, bankLedgerById, accountByClassification);
  }
  const payrollBalances = await currentAccountCreditBalances(rest, entityId, accountByClassification, ["payroll_payable"]);
  const payableAvailable = Math.max(0, payrollBalances.get("payroll_payable") || 0);
  const payrollPayableClp = Math.round(Math.min(amount, payableAvailable) * 10000) / 10000;
  const payrollExpenseClp = Math.round((amount - payrollPayableClp) * 10000) / 10000;
  const lines = [
    ...(payrollPayableClp > 0.005
      ? [{ ...postingLine(accountByClassification, "payroll_payable", payrollPayableClp, 0, `Pago de remuneración devengada a ${employee.name}`), metadata: payrollLineMetadata(transaction, employee, "payroll_payable") }]
      : []),
    ...(payrollExpenseClp > 0.005
      ? [{ ...postingLine(accountByClassification, "payroll_expense", payrollExpenseClp, 0, `Remuneración pagada a ${employee.name}`), metadata: payrollLineMetadata(transaction, employee, "payroll_expense") }]
      : []),
    { ...postingLine(accountByClassification, "suspense_asset", 0, amount, "Liberación de egreso bancario transitorio"), metadata: payrollLineMetadata(transaction, employee, "suspense_release") },
  ];
  const entry = await postAutomatedEntry(rest, profile, {
    entityId,
    periodId: periodForDate(periods, String(transaction.transaction_date)),
    date: String(transaction.transaction_date),
    description: `Pago de remuneración confirmado: ${employee.name}`,
    reference: String(transaction.operation_number || transaction.reference || transaction.id),
    sourceType: automaticKnownEmployee ? "SYSTEM" : "MANUAL",
    sourceDocumentId: null,
    sourceModule: automaticKnownEmployee ? "bank_payroll_rule" : "bank_payroll_classification",
    idempotencyKey: payrollEntryKey,
    currency: String(transaction.currency || "CLP"),
    exchangeRate: Math.max(numeric(transaction.exchange_rate), 1),
    lines,
  });
  const classifiedAt = new Date().toISOString();
  const verifiedClassification = `salary_${employee.key}`;
  await patchRows(rest, "accounting_bank_transactions", `id=eq.${transactionId}`, {
    reconciliation_status: "matched",
    metadata: {
      ...metadata,
      verified_classification: verifiedClassification,
      classification_locked: true,
      classification_policy: automaticKnownEmployee ? "management_approved_known_employee" : "human_confirmed_employee_salary",
      employee_key: employee.key,
      employee_name: employee.name,
      employee_tax_id: employee.taxId,
      classified_amount_clp: amount,
      payroll_payable_clp: payrollPayableClp,
      payroll_expense_clp: payrollExpenseClp,
      payroll_entry_id: entry.id,
      classified_at: classifiedAt,
    },
    updated_at: classifiedAt,
  });
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: automaticKnownEmployee ? "bank.payroll_classification_automated" : "bank.payroll_classification_confirmed",
    entity_type: "bank_transaction",
    entity_id_text: transactionId,
    reason: optionalText(payload.note, 500) || `Clasificación salarial confirmada para ${employee.name}.`,
    previous_value: { reconciliation_status: transaction.reconciliation_status, metadata },
    new_value: {
      employee,
      amount_clp: amount,
      payroll_payable_clp: payrollPayableClp,
      payroll_expense_clp: payrollExpenseClp,
      journal_entry_id: entry.id,
      classification: verifiedClassification,
      automation: automaticKnownEmployee ? "known_employee" : "manual",
    },
  }]);
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return { transactionId, employee, amountClp: amount, payrollPayableClp, payrollExpenseClp, entryId: entry.id, existing: false };
}

function payrollLineMetadata(transaction: JsonRecord, employee: { key: string; name: string; taxId: string }, classification: string) {
  return {
    bank_transaction_id: transaction.id,
    bank_account_id: transaction.bank_account_id,
    employee_key: employee.key,
    employee_name: employee.name,
    employee_tax_id: employee.taxId,
    operation_number: transaction.operation_number || null,
    bank_description: transaction.description || null,
    classification,
  };
}

async function previewExactReconciliations(rest: RestClient, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const from = requiredDate(payload.from);
  const to = requiredDate(payload.to);
  if (from > to) throw new HttpError(400, "La fecha inicial no puede ser posterior a la final.");
  const transactions = await selectAllRows(rest,
    `accounting_bank_transactions?select=*&entity_id=eq.${entityId}&reconciliation_status=eq.unmatched&transaction_date=gte.${from}&transaction_date=lte.${to}&order=transaction_date.asc`,
  );
  const [receivables, payables] = await Promise.all([
    selectAllRows(rest, `accounting_receivables?select=*&entity_id=eq.${entityId}&status=in.(pending,partial,overdue,collections)`),
    selectAllRows(rest, `accounting_payables?select=*&entity_id=eq.${entityId}&status=in.(pending,partial,overdue)`),
  ]);
  const matches: JsonRecord[] = [];
  for (const transaction of transactions) {
    if (asObject(transaction.metadata).manual_reconciliation_required === true) continue;
    const incoming = numeric(transaction.amount_clp) > 0;
    const documents = reconciliationDocuments(incoming ? receivables : payables, incoming);
    const transactionAmount = Math.abs(numeric(transaction.amount_clp));
    const ranked = rankReconciliationCandidates(reconciliationTransaction(transaction), documents, transactionAmount);
    const selection = selectVerifiedExactAllocation(ranked, transactionAmount);
    if (!selection) continue;
    const primary = selection.candidates[0];
    matches.push({
      transactionId: transaction.id,
      transactionDate: transaction.transaction_date,
      description: transaction.description,
      amountClp: transactionAmount,
      targetType: primary.targetType,
      targetId: primary.targetId,
      documentNumber: selection.candidates.map((candidate) => candidate.document.documentNumber).filter(Boolean).join(", "),
      counterpartyName: primary.document.counterpartyName,
      links: selection.links,
      reason: selection.reason,
    });
  }
  return {
    entityId,
    from,
    to,
    reviewed: transactions.length,
    exact: matches.length,
    untouched: transactions.length - matches.length,
    matches,
    policy: "Solo identidad exacta por RUT o folio: saldo total, abono parcial a un único documento o total exacto de todos los documentos abiertos.",
  };
}

async function confirmExactReconciliations(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const requested = Array.isArray(payload.matches) ? payload.matches.map(asObject) : [];
  if (!requested.length) return { confirmed: 0, skipped: 0, errors: [] };
  let confirmed = 0;
  let skipped = 0;
  const errors: JsonRecord[] = [];
  for (const item of requested.slice(0, 500)) {
    const transactionId = requiredUuid(item.transactionId);
    try {
      const transaction = (await selectRows(rest,
        `accounting_bank_transactions?select=*&id=eq.${transactionId}&entity_id=eq.${entityId}&reconciliation_status=eq.unmatched&limit=1`,
      ))[0];
      if (!transaction) {
        skipped += 1;
        continue;
      }
      const incoming = numeric(transaction.amount_clp) > 0;
      const table = incoming ? "accounting_receivables" : "accounting_payables";
      const rows = await selectAllRows(rest, `${table}?select=*&entity_id=eq.${entityId}&status=in.(${incoming ? "pending,partial,overdue,collections" : "pending,partial,overdue"})`);
      const amount = Math.abs(numeric(transaction.amount_clp));
      const selection = selectVerifiedExactAllocation(
        rankReconciliationCandidates(reconciliationTransaction(transaction), reconciliationDocuments(rows, incoming), amount),
        amount,
      );
      const requestedLinks = (Array.isArray(item.links) ? item.links.map(asObject) : [{
        targetType: item.targetType,
        targetId: item.targetId,
        amount,
      }]).map((link) => ({
        targetType: String(link.targetType || ""),
        targetId: String(link.targetId || ""),
        amount: Math.round(numeric(link.amount) * 100) / 100,
      })).sort((left, right) => `${left.targetType}:${left.targetId}`.localeCompare(`${right.targetType}:${right.targetId}`));
      const verifiedLinks = selection?.links.map((link) => ({
        targetType: link.targetType,
        targetId: link.targetId,
        amount: Math.round(link.amount * 100) / 100,
      })).sort((left, right) => `${left.targetType}:${left.targetId}`.localeCompare(`${right.targetType}:${right.targetId}`)) || [];
      const samePlan = requestedLinks.length === verifiedLinks.length && requestedLinks.every((link, index) =>
        link.targetType === verifiedLinks[index]?.targetType
        && link.targetId === verifiedLinks[index]?.targetId
        && Math.abs(link.amount - (verifiedLinks[index]?.amount || 0)) <= 0.01
      );
      if (!selection || !samePlan) {
        skipped += 1;
        continue;
      }
      await confirmReconciliation(rest, profile, {
        transactionId,
        automation: "exact",
        note: selection.reason,
        links: selection.links,
      });
      confirmed += 1;
    } catch (error) {
      skipped += 1;
      errors.push({ transactionId, error: error instanceof Error ? error.message : "Error inesperado." });
    }
  }
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return { confirmed, skipped, errors };
}

async function runExactReconciliations(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const preview = await previewExactReconciliations(rest, payload);
  const confirmation = await confirmExactReconciliations(rest, profile, preview);
  return { ...preview, ...confirmation };
}

function reconciliationDocuments(rows: JsonRecord[], incoming: boolean): Array<ReconciliationDocumentInput<JsonRecord>> {
  return rows.map((row) => ({
    targetType: incoming ? "receivable" : "payable",
    targetId: String(row.id),
    counterpartyName: String(row.customer_name || row.supplier_name || ""),
    counterpartyTaxId: String(row.customer_tax_id || row.supplier_tax_id || ""),
    documentNumber: String(row.document_number || ""),
    issuedOn: String(row.issued_on || ""),
    dueOn: row.due_on ? String(row.due_on) : null,
    balanceClp: numeric(row.balance_clp),
    raw: row,
  }));
}

function reconciliationTransaction(row: JsonRecord) {
  return {
    amountClp: Math.abs(numeric(row.amount_clp)),
    transactionDate: String(row.transaction_date || ""),
    description: String(row.description || ""),
    reference: row.reference ? String(row.reference) : null,
    operationNumber: row.operation_number ? String(row.operation_number) : null,
  };
}

async function accountingLedgerCoverage(rest: RestClient, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const from = requiredDate(payload.from);
  const to = requiredDate(payload.to);
  if (from > to) throw new HttpError(400, "La fecha inicial no puede ser posterior a la final.");
  const [documents, entries, reconciliations, bankTransactions] = await Promise.all([
    selectAllRows(rest, `accounting_source_documents?select=id,document_type,total_clp,net_amount,tax_amount,exchange_rate,data_quality,status,raw_payload&entity_id=eq.${entityId}&source_type=eq.FACTO&issued_on=gte.${from}&issued_on=lte.${to}&data_quality=eq.validated`).then(rows => rows.filter(isPostableFactoDocument)),
    selectAllRows(rest, `accounting_journal_entries?select=id,idempotency_key,status&entity_id=eq.${entityId}&entry_date=gte.${from}&entry_date=lte.${to}&order=id.asc`),
    selectAllRows(rest, `accounting_reconciliations?select=id,bank_transaction_id,matched_amount_clp,status,accounting_bank_transactions!inner(transaction_date)&entity_id=eq.${entityId}&status=eq.confirmed&accounting_bank_transactions.transaction_date=gte.${from}&accounting_bank_transactions.transaction_date=lte.${to}`),
    selectAllRows(rest, `accounting_bank_transactions?select=id,amount_clp,reconciliation_status&entity_id=eq.${entityId}&transaction_date=gte.${from}&transaction_date=lte.${to}&reconciliation_status=neq.ignored`),
  ]);
  const entryKeys = new Set(entries.map((entry) => String(entry.idempotency_key || "")));
  const missingFacto = documents.filter((document) => !entryKeys.has(`facto-document:${document.id}`));
  const missingReconciliations = reconciliations.filter((row) => !entryKeys.has(`bank-reconciliation:${row.id}`));
  const directlyPostedByTransaction = postedReconciliationAmounts(reconciliations, entryKeys);
  const missingBankTransactions = bankTransactions.filter((transaction) => {
    if (entryKeys.has(`bank-transaction:${transaction.id}`)) return false;
    return bankStageAmount(transaction, directlyPostedByTransaction) > 0.005;
  });
  const sales = documents.filter((document) => String(document.document_type || "").startsWith("sales_"));
  const purchases = documents.filter((document) => String(document.document_type || "").startsWith("purchase_"));
  const documentarySalesClp = sales.reduce((sum, document) => sum + signedDocumentAmount(document), 0);
  const documentaryPurchasesClp = purchases.reduce((sum, document) => sum + signedDocumentAmount(document), 0);
  return {
    entityId,
    from,
    to,
    factoDocuments: documents.length,
    factoDocumentsPending: missingFacto.length,
    confirmedReconciliations: reconciliations.length,
    reconciliationsPending: missingReconciliations.length,
    bankTransactions: bankTransactions.length,
    bankTransactionsPending: missingBankTransactions.length,
    postedEntries: entries.filter((entry) => ["posted", "reversed"].includes(String(entry.status))).length,
    unmatchedBankTransactions: bankTransactions.filter((transaction) => ["unmatched", "partial"].includes(String(transaction.reconciliation_status))).length,
    documentarySalesClp,
    documentaryPurchasesClp,
    documentaryDifferenceClp: documentarySalesClp - documentaryPurchasesClp,
    profitabilityCertified: false,
    profitabilityNote: "La diferencia documental no es utilidad neta. Las compras quedan en una cuenta transitoria hasta clasificar inventario, costo de venta y gastos devengados.",
    complete: missingFacto.length === 0 && missingReconciliations.length === 0 && missingBankTransactions.length === 0,
  };
}

async function accruePayroll(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const requested = Array.isArray(payload.periods) ? payload.periods.map(asObject) : [];
  if (!requested.length) throw new HttpError(400, "Debes indicar al menos un período de remuneraciones.");
  const [accounts, periods] = await Promise.all([
    selectAllRows(rest, `accounting_accounts?select=id,classification&entity_id=eq.${entityId}&active=eq.true&allows_posting=eq.true`),
    selectAllRows(rest, `accounting_periods?select=id,starts_on,ends_on,status&entity_id=eq.${entityId}&status=neq.closed`),
  ]);
  const accountByClassification = new Map(accounts.map((account) => [String(account.classification), String(account.id)]));
  const results: JsonRecord[] = [];
  for (const row of requested) {
    const period = requiredText(row.period, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new HttpError(400, `Período de remuneraciones inválido: ${period}.`);
    const [year, month] = period.split("-").map(Number);
    const date = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const gross = Math.round(Math.abs(numeric(row.grossClp)) * 10000) / 10000;
    const net = Math.round(Math.abs(numeric(row.netClp)) * 10000) / 10000;
    const employer = Math.round(Math.abs(numeric(row.employerContributionsClp)) * 10000) / 10000;
    if (gross <= 0 || net <= 0 || net > gross) throw new HttpError(400, `Montos de remuneraciones inválidos para ${period}.`);
    const withholdings = Math.round((gross - net + employer) * 10000) / 10000;
    const source = (await upsertRows(rest, "accounting_source_documents", [{
      entity_id: entityId,
      source_type: "SYSTEM",
      source_id: period,
      source_key: `payroll:${period}`,
      document_type: "payroll_settlement",
      external_id: `REM-${period}`,
      folio: `REM-${period}`,
      counterpart_name: optionalText(row.employeeName, 160) || "Personal de la empresa",
      issued_on: date,
      due_on: date,
      currency: "CLP",
      exchange_rate: 1,
      net_amount: gross,
      tax_amount: 0,
      exempt_amount: employer,
      total_amount: gross + employer,
      total_clp: gross + employer,
      status: "validated",
      data_quality: "validated",
      raw_payload: {
        period,
        gross_clp: gross,
        net_clp: net,
        employer_contributions_clp: employer,
        payroll_withholdings_clp: withholdings,
        evidence: optionalText(row.evidence, 500) || null,
        health_basis: optionalText(row.healthBasis, 80) || null,
        accounting_policy: "payroll_accrual_from_verified_payslip",
      },
      source_created_at: new Date().toISOString(),
      source_updated_at: new Date().toISOString(),
      observed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }], "entity_id,source_type,source_key"))[0];
    await postAutomatedEntry(rest, profile, {
      entityId,
      periodId: periodForDate(periods, date),
      date,
      description: `Devengo de remuneraciones ${period}`,
      reference: `REM-${period}`,
      sourceType: "SYSTEM",
      sourceDocumentId: String(source.id),
      idempotencyKey: `payroll-accrual:${period}`,
      currency: "CLP",
      exchangeRate: 1,
      lines: [
        postingLine(accountByClassification, "payroll_expense", gross, 0, `Remuneración imponible ${period}`),
        postingLine(accountByClassification, "payroll_employer_expense", employer, 0, `Cargas patronales ${period}`),
        postingLine(accountByClassification, "payroll_payable", 0, net, `Remuneración líquida por pagar ${period}`),
        postingLine(accountByClassification, "payroll_withholdings", 0, withholdings, `Cotizaciones y retenciones por pagar ${period}`),
      ],
    });
    results.push({ period, grossClp: gross, netClp: net, employerContributionsClp: employer, withholdingsClp: withholdings });
  }
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return { accrued: results.length, periods: results };
}

async function postVerifiedBankClassifications(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const from = requiredDate(payload.from);
  const to = requiredDate(payload.to);
  if (from > to) throw new HttpError(400, "La fecha inicial no puede ser posterior a la final.");
  const [accounts, periods, transactions, entries, payrollSources] = await Promise.all([
    selectAllRows(rest, `accounting_accounts?select=id,classification&entity_id=eq.${entityId}&active=eq.true&allows_posting=eq.true`),
    selectAllRows(rest, `accounting_periods?select=id,starts_on,ends_on,status&entity_id=eq.${entityId}&status=neq.closed`),
    selectAllRows(rest, `accounting_bank_transactions?select=*&entity_id=eq.${entityId}&transaction_date=gte.${from}&transaction_date=lte.${to}&reconciliation_status=eq.unmatched&order=transaction_date.asc,created_at.asc,id.asc`),
    selectAllRows(rest, `accounting_journal_entries?select=id,idempotency_key,status&entity_id=eq.${entityId}&status=in.(posted,reversed)&order=id.asc`),
    selectAllRows(rest, `accounting_source_documents?select=id,issued_on,due_on&entity_id=eq.${entityId}&document_type=eq.payroll_settlement&data_quality=eq.validated&order=issued_on.desc`),
  ]);
  const accountByClassification = new Map(accounts.map((account) => [String(account.classification), String(account.id)]));
  const entryKeys = new Set(entries.map((entry) => String(entry.idempotency_key || "")));
  const payrollBalances = await currentAccountCreditBalances(rest, entityId, accountByClassification, [
    "payroll_payable",
    "payroll_withholdings",
  ]);
  const lastPayrollDate = payrollSources.reduce((latest, row) => {
    const candidate = String(row.due_on || row.issued_on || "");
    return candidate > latest ? candidate : latest;
  }, "");
  const payrollPaymentCutoff = lastPayrollDate
    ? new Date(`${lastPayrollDate}T00:00:00.000Z`).getTime() + 31 * 86400000
    : 0;
  let payrollPosted = 0;
  let payrollAmountClp = 0;
  const payrollDetails: JsonRecord[] = [];
  for (const transaction of transactions) {
    if (numeric(transaction.amount_clp) >= 0) continue;
    const normalized = normalizeText(transaction.description);
    const classification = normalized.includes("previred")
      ? "payroll_withholdings"
      : /\b(sueldo|sueldos|remuneracion|remuneraciones|nomina|payroll)\b/.test(normalized)
      ? "payroll_payable"
      : "";
    if (!classification) continue;
    if (payrollPaymentCutoff && new Date(`${transaction.transaction_date}T00:00:00.000Z`).getTime() > payrollPaymentCutoff) continue;
    const idempotencyKey = `bank-payroll-settlement:${transaction.id}:${classification}`;
    if (entryKeys.has(idempotencyKey)) continue;
    const available = Math.max(0, payrollBalances.get(classification) || 0);
    const amount = Math.round(Math.min(Math.abs(numeric(transaction.amount_clp)), available) * 10000) / 10000;
    if (amount <= 0.005) continue;
    await postAutomatedEntry(rest, profile, {
      entityId,
      periodId: periodForDate(periods, String(transaction.transaction_date)),
      date: String(transaction.transaction_date),
      description: classification === "payroll_withholdings"
        ? "Pago previsional verificado en cartola bancaria"
        : "Pago de remuneración identificado explícitamente en cartola bancaria",
      reference: String(transaction.operation_number || transaction.reference || transaction.id),
      sourceType: "SYSTEM",
      sourceDocumentId: null,
      idempotencyKey,
      currency: String(transaction.currency || "CLP"),
      exchangeRate: Math.max(numeric(transaction.exchange_rate), 1),
      lines: [
        postingLine(accountByClassification, classification, amount, 0, "Disminución de obligación laboral verificada"),
        postingLine(accountByClassification, "suspense_asset", 0, amount, "Liberación de egreso bancario transitorio"),
      ],
    });
    payrollBalances.set(classification, Math.max(0, available - amount));
    payrollPosted += 1;
    payrollAmountClp += amount;
    payrollDetails.push({ transactionId: transaction.id, classification, amountClp: amount });
    entryKeys.add(idempotencyKey);
    await markBankTransactionClassified(rest, transaction, amount, classification, "verified_payroll_description");
  }

  const ownCompanyTransactions = transactions.filter((transaction) => isOwnCompanyBankTransfer(transaction));
  const incoming = ownCompanyTransactions.filter((transaction) => numeric(transaction.amount_clp) > 0);
  const outgoing = ownCompanyTransactions.filter((transaction) => numeric(transaction.amount_clp) < 0);
  const candidates = outgoing.map((debit) => ({
    debit,
    credits: incoming.filter((credit) =>
      String(credit.transaction_date) === String(debit.transaction_date)
      && String(credit.bank_account_id) !== String(debit.bank_account_id)
      && Math.abs(Math.abs(numeric(credit.amount_clp)) - Math.abs(numeric(debit.amount_clp))) <= 0.005
    ),
  })).filter((candidate) => candidate.credits.length === 1);
  let transfersPosted = 0;
  let transfersAmountClp = 0;
  const transferDetails: JsonRecord[] = [];
  for (const candidate of candidates) {
    const credit = candidate.credits[0];
    const reverseCount = outgoing.filter((debit) =>
      String(debit.transaction_date) === String(credit.transaction_date)
      && String(debit.bank_account_id) !== String(credit.bank_account_id)
      && Math.abs(Math.abs(numeric(debit.amount_clp)) - Math.abs(numeric(credit.amount_clp))) <= 0.005
    ).length;
    if (reverseCount !== 1) continue;
    const ids = [String(candidate.debit.id), String(credit.id)].sort();
    const idempotencyKey = `bank-internal-transfer:${ids.join(":")}`;
    if (entryKeys.has(idempotencyKey)) continue;
    const amount = Math.round(Math.abs(numeric(candidate.debit.amount_clp)) * 10000) / 10000;
    await postAutomatedEntry(rest, profile, {
      entityId,
      periodId: periodForDate(periods, String(candidate.debit.transaction_date)),
      date: String(candidate.debit.transaction_date),
      description: "Transferencia interna verificada entre cuentas de la empresa",
      reference: ids.join(" / "),
      sourceType: "SYSTEM",
      sourceDocumentId: null,
      idempotencyKey,
      currency: "CLP",
      exchangeRate: 1,
      lines: [
        postingLine(accountByClassification, "suspense_liability", amount, 0, "Liberación de ingreso por transferencia interna"),
        postingLine(accountByClassification, "suspense_asset", 0, amount, "Liberación de egreso por transferencia interna"),
      ],
    });
    await Promise.all([
      markBankTransactionClassified(rest, candidate.debit, amount, "internal_transfer", "exact_own_company_pair"),
      markBankTransactionClassified(rest, credit, amount, "internal_transfer", "exact_own_company_pair"),
    ]);
    transfersPosted += 1;
    transfersAmountClp += amount;
    transferDetails.push({ outgoingTransactionId: candidate.debit.id, incomingTransactionId: credit.id, amountClp: amount });
    entryKeys.add(idempotencyKey);
  }
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return {
    entityId,
    payroll: { posted: payrollPosted, amountClp: payrollAmountClp, details: payrollDetails },
    internalTransfers: { posted: transfersPosted, amountClp: transfersAmountClp, details: transferDetails },
    safeguards: {
      payroll: "Sólo PREVIRED o texto explícito de sueldo/remuneración, limitado al pasivo devengado y a la ventana de pago.",
      internalTransfers: "Mismo día, mismo monto, cuentas distintas, identificación propia en ambos lados y coincidencia única.",
    },
  };
}

async function currentAccountCreditBalances(
  rest: RestClient,
  entityId: string,
  accounts: Map<string, string>,
  classifications: string[],
) {
  const result = new Map<string, number>();
  for (const classification of classifications) {
    const accountId = postingAccount(accounts, classification);
    const lines = await selectAllRows(rest,
      `accounting_journal_lines?select=debit_clp,credit_clp,accounting_journal_entries!inner(entity_id,status)&account_id=eq.${accountId}&accounting_journal_entries.entity_id=eq.${entityId}&accounting_journal_entries.status=in.(posted,reversed)&order=id.asc`,
    );
    result.set(classification, Math.round(lines.reduce((sum, line) => sum + numeric(line.credit_clp) - numeric(line.debit_clp), 0) * 10000) / 10000);
  }
  return result;
}

function isOwnCompanyBankTransfer(transaction: JsonRecord) {
  const description = normalizeText(transaction.description);
  return description.includes("77724382 9") || description.includes("importadora latin chile");
}

async function markBankTransactionClassified(
  rest: RestClient,
  transaction: JsonRecord,
  classifiedAmount: number,
  classification: string,
  policy: string,
) {
  const total = Math.abs(numeric(transaction.amount_clp));
  const full = Math.abs(total - classifiedAmount) <= 0.005;
  const metadata = asObject(transaction.metadata);
  await patchRows(rest, "accounting_bank_transactions", `id=eq.${transaction.id}`, {
    reconciliation_status: full ? "matched" : "partial",
    metadata: {
      ...metadata,
      verified_classification: classification,
      classified_amount_clp: classifiedAmount,
      classification_policy: policy,
      classified_at: new Date().toISOString(),
    },
    updated_at: new Date().toISOString(),
  });
}

async function centralizeFactoDocuments(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  if (!Array.isArray(payload.documentIds) || !payload.documentIds.length || payload.documentIds.length > 100) throw new HttpError(400, "Selecciona de 1 a 100 documentos.");
  const ids = [...new Set(payload.documentIds.map(requiredUuid))];
  const documents = await selectAllRows(rest, `accounting_source_documents?select=*&entity_id=eq.${entityId}&source_type=eq.FACTO&id=in.(${ids.join(",")})&order=issued_on.asc`);
  if (documents.length !== ids.length || documents.some(row => !isPostableFactoDocument(row))) throw new HttpError(409, "Los documentos deben estar validados y tener un tipo y dirección compatibles.");
  const periods = await selectAllRows(rest, `accounting_periods?select=id,starts_on,ends_on,status&entity_id=eq.${entityId}&status=neq.closed`);
  const allAccounts = await selectAllRows(rest, `accounting_accounts?select=id,classification,active,allows_posting&entity_id=eq.${entityId}`);
  const accounts = allAccounts.filter(a => a.active === true && a.allows_posting === true);
  const accountMap = new Map(accounts.map(row => [String(row.classification), String(row.id)]));
  const adjustmentDate = payload.closedPeriodAdjustmentDate ? requiredDate(payload.closedPeriodAdjustmentDate) : null;
  const reviewedPosting = payload.preview === true || payload.reviewKey !== undefined;
  if (reviewedPosting) {
    if (documents.length !== 1 || adjustmentDate) throw new HttpError(400, "La revision individual conserva la fecha original de un solo documento.");
    const document = documents[0];
    try {
      const preview = factoPostingPreview(document);
      if (!periods.some(p => p.status === "open" && preview.date >= String(p.starts_on) && preview.date <= String(p.ends_on)))
        throw new Error("El periodo original debe estar abierto.");
      factoPostingDate(document, periods, null, accountingToday());
      const entries = await selectAllRows(rest, `accounting_journal_entries?select=id,status,idempotency_key&entity_id=eq.${entityId}&source_document_id=eq.${document.id}`);
      const lines = entries.length ? await selectAllRows(rest, `accounting_journal_lines?select=entry_id,account_id,debit_clp,credit_clp&entry_id=in.(${entries.map(e => e.id).join(",")})`) : [];
      assertUnpostedFactoSource(entries, lines, allAccounts);
      for (const classification of ["receivables", "net_sales", "vat_debit"]) {
        if (accounts.filter(a => a.classification === classification).length !== 1) throw new Error(`Revisar la cuenta contable de ${classification}.`);
      }
      if (payload.preview === true) return { preview, bankBalanceAdjustments: 0 };
      if (payload.reviewKey !== preview.reviewKey) throw new Error("El documento cambio desde la previsualizacion. Revisalo otra vez antes de confirmar.");
      if (payload.confirmed !== true) throw new Error("Falta la confirmacion explicita del asiento revisado.");
    } catch (error) {
      throw new HttpError(409, error instanceof Error ? error.message : "No se pudo verificar el documento.");
    }
  }
  // Validate every posting date before starting the bounded batch.
  const postingDates = documents.map(document => factoPostingDate(document, periods, adjustmentDate, accountingToday()));
  for (const document of documents) assertFactoDocumentNotRejected(document);
  const results: JsonRecord[] = [];
  for (const [index, document] of documents.entries()) {
    const postingDate = postingDates[index];
    const created = await postFactoDocument(rest, profile, document, periods, accountMap, postingDate);
    if (reviewedPosting) {
      const saved = (await selectRows(rest, `accounting_journal_entries?select=id,status,entry_date,source_document_id&entity_id=eq.${entityId}&id=eq.${created.id}&limit=1`))[0];
      const savedLines = await selectAllRows(rest, `accounting_journal_lines?select=account_id,debit_clp,credit_clp&entry_id=eq.${created.id}`);
      assertFactoPostingSaved(factoPostingPreview(document), saved || {}, savedLines, accounts);
    }
    await patchRows(rest, "accounting_source_documents", `id=eq.${document.id}&entity_id=eq.${entityId}`, { status: "posted" });
    results.push({ id: document.id, folio: document.folio });
  }
  return { documents: results, bankBalanceAdjustments: 0 };
}

async function prepareAccountingLedger(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const from = requiredDate(payload.from);
  const to = requiredDate(payload.to);
  const batchSize = Math.min(Math.max(Math.trunc(numeric(payload.batchSize) || 50), 1), 200);
  const [documents, reconciliations, bankTransactions, entries, accounts, periods, bankAccounts] = await Promise.all([
    selectAllRows(rest, `accounting_source_documents?select=*&entity_id=eq.${entityId}&source_type=eq.FACTO&issued_on=gte.${from}&issued_on=lte.${to}&data_quality=eq.validated&order=issued_on.asc`),
    selectAllRows(rest, `accounting_reconciliations?select=*,accounting_bank_transactions!inner(*)&entity_id=eq.${entityId}&status=eq.confirmed&accounting_bank_transactions.transaction_date=gte.${from}&accounting_bank_transactions.transaction_date=lte.${to}&order=confirmed_at.asc`),
    selectAllRows(rest, `accounting_bank_transactions?select=*&entity_id=eq.${entityId}&transaction_date=gte.${from}&transaction_date=lte.${to}&reconciliation_status=neq.ignored&order=transaction_date.asc,created_at.asc`),
    selectAllRows(rest, `accounting_journal_entries?select=id,idempotency_key,status&entity_id=eq.${entityId}&entry_date=gte.${from}&entry_date=lte.${to}&order=id.asc`),
    selectAllRows(rest, `accounting_accounts?select=id,classification,active,allows_posting&entity_id=eq.${entityId}&active=eq.true&allows_posting=eq.true`),
    selectAllRows(rest, `accounting_periods?select=id,starts_on,ends_on,status&entity_id=eq.${entityId}&status=neq.closed`),
    selectAllRows(rest, `accounting_bank_accounts?select=id,ledger_account_id&entity_id=eq.${entityId}`),
  ]);
  const entryKeys = new Set(entries.map((entry) => String(entry.idempotency_key || "")));
  const accountByClassification = new Map(accounts.map((account) => [String(account.classification), String(account.id)]));
  const bankLedgerById = new Map(bankAccounts.map((account) => [String(account.id), String(account.ledger_account_id)]));
  const directlyPostedByTransaction = postedReconciliationAmounts(reconciliations, entryKeys);
  const pending: Array<{ type: "document" | "bank_transaction" | "reconciliation"; row: JsonRecord; amountClp?: number }> = [
    ...documents.filter((row) => isPostableFactoDocument(row) && !entryKeys.has(`facto-document:${row.id}`)).map((row) => ({ type: "document" as const, row })),
    ...bankTransactions
      .filter((row) => !entryKeys.has(`bank-transaction:${row.id}`))
      .map((row) => ({ type: "bank_transaction" as const, row, amountClp: bankStageAmount(row, directlyPostedByTransaction) }))
      .filter((item) => numeric(item.amountClp) > 0.005),
    ...reconciliations.filter((row) => !entryKeys.has(`bank-reconciliation:${row.id}`)).map((row) => ({ type: "reconciliation" as const, row })),
  ];
  let posted = 0;
  let skipped = 0;
  const errors: JsonRecord[] = [];
  for (const item of pending.slice(0, batchSize)) {
    try {
      if (item.type === "document") {
        await postFactoDocument(rest, profile, item.row, periods, accountByClassification);
      } else if (item.type === "bank_transaction") {
        await postBankTransaction(rest, profile, item.row, numeric(item.amountClp), periods, bankLedgerById, accountByClassification);
      } else {
        await postConfirmedReconciliation(rest, profile, item.row, periods, bankLedgerById, accountByClassification);
      }
      posted += 1;
    } catch (error) {
      skipped += 1;
      errors.push({ type: item.type, id: item.row.id, error: error instanceof Error ? error.message : "Error inesperado." });
    }
  }
  const remaining = Math.max(pending.length - posted, 0);
  let bankBalanceAdjustments = 0;
  if (remaining === 0 && skipped === 0) {
    bankBalanceAdjustments = await postBankBalanceAdjustments(
      rest, profile, entityId, bankTransactions, periods, bankLedgerById, accountByClassification,
    );
  }
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return {
    posted,
    skipped,
    errors,
    remaining,
    bankBalanceAdjustments,
    coverage: await accountingLedgerCoverage(rest, { entityId, from, to }),
  };
}

function postedReconciliationAmounts(reconciliations: JsonRecord[], entryKeys: Set<string>) {
  const totals = new Map<string, number>();
  for (const reconciliation of reconciliations) {
    if (!entryKeys.has(`bank-reconciliation:${reconciliation.id}`)) continue;
    const transactionId = String(reconciliation.bank_transaction_id || "");
    if (!transactionId) continue;
    totals.set(transactionId, (totals.get(transactionId) || 0) + Math.abs(numeric(reconciliation.matched_amount_clp)));
  }
  return totals;
}

function bankStageAmount(transaction: JsonRecord, directlyPostedByTransaction: Map<string, number>) {
  const total = Math.abs(numeric(transaction.amount_clp));
  const alreadyPosted = directlyPostedByTransaction.get(String(transaction.id || "")) || 0;
  return Math.max(Math.round((total - alreadyPosted) * 10000) / 10000, 0);
}

async function postFactoDocument(
  rest: RestClient,
  profile: Profile,
  document: JsonRecord,
  periods: JsonRecord[],
  accounts: Map<string, string>,
  postingDate = String(document.issued_on),
) {
  assertFactoDocumentNotRejected(document);
  const type = String(document.document_type || "");
  const sale = type.startsWith("sales_");
  const purchase = type.startsWith("purchase_");
  if (!isPostableFactoDocument(document)) throw new Error(`Documento Facto no validado o con dirección/tipo incompatible: ${type || "sin tipo"}.`);
  const conflict = await bankPurchaseConflict(path => selectRows(rest, path), document);
  if (conflict) throw new HttpError(409, conflict);
  const total = Math.round(Math.abs(numeric(document.total_clp)) * 10000) / 10000;
  if (total <= 0) throw new Error("El documento no tiene total CLP válido.");
  const exchangeRate = document.currency === "CLP" ? 1 : numeric(document.exchange_rate);
  if (exchangeRate <= 0) throw new Error("Falta un tipo de cambio validado.");
  const tax = Math.min(total, Math.max(0, Math.round(numeric(document.tax_amount) * exchangeRate * 10000) / 10000));
  const economic = Math.round((total - tax) * 10000) / 10000;
  const creditNote = type.includes("credit_note");
  const lines: Array<{ accountId: string; debit: number; credit: number; description: string }> = [];
  if (sale) {
    lines.push(postingLine(accounts, "receivables", creditNote ? 0 : total, creditNote ? total : 0, "Cliente / documento por cobrar"));
    if (economic > 0) lines.push(postingLine(accounts, "net_sales", creditNote ? economic : 0, creditNote ? 0 : economic, "Venta neta Facto"));
    if (tax > 0) lines.push(postingLine(accounts, "vat_debit", creditNote ? tax : 0, creditNote ? 0 : tax, "IVA débito fiscal Facto"));
  } else {
    if (economic > 0) lines.push(postingLine(accounts, "suspense_asset", creditNote ? 0 : economic, creditNote ? economic : 0, "Compra pendiente de clasificación contable"));
    if (tax > 0) lines.push(postingLine(accounts, "vat_credit", creditNote ? 0 : tax, creditNote ? tax : 0, "IVA crédito fiscal Facto"));
    lines.push(postingLine(accounts, "payables", creditNote ? total : 0, creditNote ? 0 : total, "Proveedor / documento por pagar"));
  }
  return await postAutomatedEntry(rest, profile, {
    entityId: String(document.entity_id),
    periodId: periodForDate(periods, postingDate),
    date: postingDate,
    description: `${creditNote ? "Nota de crédito" : sale ? "Venta" : "Compra"} Facto ${String(document.folio || document.external_id || "")}${creditNote && factoReferenceLabel(asObject(document.raw_payload)) ? ` / ${factoReferenceLabel(asObject(document.raw_payload))}` : ""}${postingDate !== document.issued_on ? ` / Regularización de documento ${document.issued_on}, período original cerrado` : ""}`.trim(),
    reference: String(document.folio || document.external_id || document.id),
    sourceType: "FACTO",
    sourceDocumentId: String(document.id),
    idempotencyKey: `facto-document:${document.id}`,
    currency: String(document.currency || "CLP"),
    exchangeRate,
    lines,
  });
}

async function reviewFactoCostReturn(rest: RestClient, profile: Profile, requestId: string, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  requiredUuid(payload.sourceDocumentId);
  if (payload.preview !== true && (payload.confirmed !== true || typeof payload.reviewKey !== "string"))
    throw new HttpError(400, "Revisa y confirma la reversa antes de registrarla.");
  const [documents, lines, accounts, periods, entries, managementRecords] = await Promise.all([
    readSourceDocumentSummaries(path => selectRows(rest, `${path}&source_type=eq.FACTO`), entityId, "9999-12-31"),
    selectAllRows(rest, `accounting_journal_lines?select=id,account_id,debit_clp,credit_clp,accounting_journal_entries!inner(id,entity_id,source_document_id,status,entry_date,description)&accounting_journal_entries.entity_id=eq.${entityId}&order=id.asc`),
    selectAllRows(rest, `accounting_accounts?select=id,entity_id,classification,account_type,active,allows_posting&entity_id=eq.${entityId}&order=id.asc`),
    selectAllRows(rest, `accounting_periods?select=*&entity_id=eq.${entityId}&order=id.asc`),
    selectAllRows(rest, `accounting_journal_entries?select=id,entity_id,idempotency_key,status&entity_id=eq.${entityId}&idempotency_key=like.facto-*&order=id.asc`),
    payload.kind === "undelivered" ? selectAllRows(rest, `accounting_management_cost_reviews?select=*&entity_id=eq.${entityId}&source_document_id=eq.${requiredUuid(payload.sourceDocumentId)}&order=revision.desc`) : Promise.resolve([]),
  ]);
  let preview: FactoCostReturnPreview;
  try { preview = previewFactoCostReturn(payload, documents, lines, accounts, periods, entries, accountingToday(), managementRecords); }
  catch (error) { throw new HttpError(409, error instanceof Error ? error.message : "No se pudo verificar la devolucion."); }
  if (payload.preview === true) return { preview };
  if (payload.reviewKey !== preview.reviewKey) throw new HttpError(409, "Cambio la evidencia desde la revision. Actualiza y revisa nuevamente; no se registro la reversa.");
  return postFactoCostEntry(rest, profile, requestId, payload, preview);
}

async function postFactoCostEntry(
  rest: RestClient,
  profile: Profile,
  requestId: string,
  payload: JsonRecord,
  reviewedReturn?: FactoCostReturnPreview,
) {
  const entityId = requiredUuid(payload.entityId);
  const sourceDocumentId = requiredUuid(payload.sourceDocumentId);
  const amountClp = Math.round(Number(payload.amountClp) * 10000) / 10000;
  if (!Number.isFinite(amountClp) || amountClp <= 0) throw new HttpError(400, "El costo de venta Facto debe ser mayor que cero.");

  const document = (await selectRows(
    rest,
    `accounting_source_documents?select=*&id=eq.${sourceDocumentId}&entity_id=eq.${entityId}&source_type=eq.FACTO&limit=1`,
  ))[0];
  if (!document) throw new HttpError(404, "No se encontró el documento Facto asociado al asiento.");
  try {
    assertFactoDocumentNotRejected(document);
  } catch (error) {
    throw new HttpError(409, error instanceof Error ? error.message : "Documento rechazado por el SII.");
  }
  const documentType = String(document.document_type || "");
  if (!documentType.startsWith("sales_") || !isPostableFactoDocument(document)) {
    throw new HttpError(409, "El costo de venta solo puede asociarse a un documento de venta Facto.");
  }

  const [periods, accounts] = await Promise.all([
    selectRows(rest, `accounting_periods?select=*&entity_id=eq.${entityId}&status=in.(open,review)&order=starts_on.asc`),
    selectRows(rest, `accounting_accounts?select=id,classification&entity_id=eq.${entityId}&active=eq.true`),
  ]);
  const accountByClassification = new Map(
    accounts.map((account) => [String(account.classification), String(account.id)]),
  );
  const issuedOn = requiredDate(document.issued_on);
  const creditNote = documentType.includes("credit_note");
  if (creditNote && (!reviewedReturn || reviewedReturn.id !== sourceDocumentId || reviewedReturn.date !== issuedOn || reviewedReturn.amountClp !== amountClp))
    throw new HttpError(409, "Las notas de credito requieren revision separada de su costo y devolucion fisica.");
  const evidence = optionalText(payload.evidence, 500);
  if (!evidence || evidence.length < 20) throw new HttpError(400, "Indica la evidencia del Libro Diario Facto que respalda este costo.");
  const idempotencyKey = reviewedReturn ? costReturnKey(reviewedReturn.invoiceId) : `facto-cost:${sourceDocumentId}`;
  const existingEntry = (await selectRows(
    rest,
    `accounting_journal_entries?select=id,status,source_document_id,entry_date&entity_id=eq.${entityId}&idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&limit=1`,
  ))[0];
  if (existingEntry) {
    if (existingEntry.source_document_id !== sourceDocumentId || existingEntry.entry_date !== issuedOn)
      throw new HttpError(409, "El registro existente corresponde a otra nota o fecha. No se duplico la devolucion.");
    const existingLines = await selectRows(rest, `accounting_journal_lines?select=account_id,debit_clp,credit_clp&entry_id=eq.${existingEntry.id}&order=line_number.asc`);
    let actualAmount: number;
    try {
      actualAmount = assertExistingFactoCost(existingEntry, existingLines,
        postingAccount(accountByClassification, "cost_of_sales"), postingAccount(accountByClassification, "inventory"), amountClp, creditNote);
    } catch (error) {
      throw new HttpError(409, error instanceof Error ? error.message : "El costo existente requiere revision.");
    }
    return {
      entryId: existingEntry.id,
      sourceDocumentId,
      folio: document.folio,
      amountClp: actualAmount,
      status: existingEntry.status,
      existing: true,
    };
  }
  const linkedCosts = await selectRows(rest,
    `accounting_journal_lines?select=id,accounting_journal_entries!inner(entity_id,source_document_id,status)&account_id=eq.${postingAccount(accountByClassification, "cost_of_sales")}&accounting_journal_entries.entity_id=eq.${entityId}&accounting_journal_entries.source_document_id=eq.${sourceDocumentId}&accounting_journal_entries.status=in.(posted,reversed)&limit=1`,
  );
  if (linkedCosts.length) throw new HttpError(409, "Este documento ya tiene un asiento de costo asociado. Revisa el existente para evitar duplicarlo.");
  let relatedNoteIds: string[] = [];
  if (!creditNote) {
    const documents = await readSourceDocumentSummaries(path => selectRows(rest, `${path}&source_type=eq.FACTO`), entityId, "9999-12-31");
    try { relatedNoteIds = originalCostRelatedNotes(document, documents, payload.originalCostOnlyConfirmed); }
    catch (error) { throw new HttpError(409, error instanceof Error ? error.message : "Las notas relacionadas requieren revision."); }
    const priorMovements = await selectRows(rest,
      `accounting_journal_lines?select=id,accounting_journal_entries!inner(entity_id,source_document_id,status)&account_id=in.(${postingAccount(accountByClassification, "cost_of_sales")},${postingAccount(accountByClassification, "inventory")})&accounting_journal_entries.entity_id=eq.${entityId}&accounting_journal_entries.source_document_id=in.(${[sourceDocumentId, ...relatedNoteIds].join(",")})&limit=1`);
    if (priorMovements.length) throw new HttpError(409, "Hay costo, borrador o reversa en la factura o sus notas. Requiere conciliacion conjunta, sin duplicar registros.");
  }
  const undelivered = reviewedReturn?.kind === "undelivered";
  const replacement = reviewedReturn?.replacement;
  const adjustmentMetadata = replacement
    ? { policy: "verified_reinvoice", physical_stock_movement: false, replacement, original_invoice_id: reviewedReturn.invoiceId }
    : undelivered ? { policy: "verified_historical_undelivered_adjustment", physical_stock_movement: false, ...reviewedReturn.unitEvidence } : {};
  const lines = creditNote
    ? [
      {
        ...postingLine(accountByClassification, "inventory", amountClp, 0, replacement ? "Correccion de inventario contable por refacturacion" : undelivered ? "Correccion contable de inventario por mercaderia no entregada" : "Reverso de inventario por nota de crédito Facto"),
        metadata: { facto_account_code: "1201", evidence, ...adjustmentMetadata },
      },
      {
        ...postingLine(accountByClassification, "cost_of_sales", 0, amountClp, replacement ? "Reversa de costo de factura anulada por refacturacion" : undelivered ? "Correccion de costo historico por no entrega, revisada en CRM" : "Reverso de costo de venta Facto"),
        metadata: { facto_account_code: "5101", evidence, ...adjustmentMetadata },
      },
    ]
    : [
      {
        ...postingLine(accountByClassification, "cost_of_sales", amountClp, 0, "Costo de ventas de mercaderías Facto"),
        metadata: { facto_account_code: "5101", evidence },
      },
      {
        ...postingLine(accountByClassification, "inventory", 0, amountClp, "Salida de inventario de mercaderías Facto"),
        metadata: { facto_account_code: "1201", evidence },
      },
    ];
  const entry = await postAutomatedEntry(rest, profile, {
    entityId,
    periodId: periodForDate(reviewedReturn ? periods.filter(p => p.status === "open") : periods, issuedOn),
    date: issuedOn,
    description: replacement ? `Ajuste CRM por refacturacion NC ${reviewedReturn.folio}: F${reviewedReturn.invoiceFolio} a F${replacement.folio}`
      : `${undelivered ? "Ajuste CRM por no entrega, NC" : creditNote ? "Reverso de costo Facto" : "Costo de venta Facto"} ${String(document.folio || document.external_id || "")}`.trim(),
    reference: String(document.folio || document.external_id || sourceDocumentId),
    sourceType: "FACTO",
    sourceDocumentId,
    sourceModule: "facto_accounting_entry",
    idempotencyKey,
    currency: "CLP",
    exchangeRate: 1,
    lines,
  });
  // Another request may have won the idempotency key after the initial read.
  const savedEntry = (await selectRows(rest, `accounting_journal_entries?select=id,status,source_document_id,entry_date&id=eq.${entry.id}&entity_id=eq.${entityId}&limit=1`))[0];
  const savedLines = await selectRows(rest, `accounting_journal_lines?select=account_id,debit_clp,credit_clp&entry_id=eq.${entry.id}&order=line_number.asc`);
  try {
    if (savedEntry?.source_document_id !== sourceDocumentId || savedEntry?.entry_date !== issuedOn)
      throw new Error("El registro persistido corresponde a otro documento o fecha. Revisar antes de repetir.");
    assertExistingFactoCost(savedEntry || {}, savedLines,
      postingAccount(accountByClassification, "cost_of_sales"), postingAccount(accountByClassification, "inventory"), amountClp, creditNote);
  } catch (error) {
    throw new HttpError(409, error instanceof Error ? error.message : "El costo guardado requiere revision.");
  }
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: replacement ? "facto.reinvoiced_cost_adjusted" : undelivered ? "facto.undelivered_cost_adjusted" : "facto.cost_entry_imported",
    entity_type: "journal_entry",
    entity_id_text: String(entry.id),
    correlation_id: requestIdToUuid(requestId),
    new_value: {
      source_document_id: sourceDocumentId,
      folio: document.folio || null,
      amount_clp: amountClp,
      source_module: "facto_accounting_entry",
      evidence,
      ...(!creditNote ? { original_cost_only: true, related_credit_note_ids: relatedNoteIds } : {}),
      ...(reviewedReturn ? { invoice_id: reviewedReturn.invoiceId, original_cost: reviewedReturn.originalCost,
        other_reversals: reviewedReturn.otherReversals, saleable_return_confirmed: reviewedReturn.kind === "saleable_return", adjustment_kind: reviewedReturn.kind,
        ...(replacement ? { replacement, single_delivery_confirmed: true, historical_allocation_confirmed: true, physical_stock_movement: false, refund_recorded: false } : {}),
        ...(undelivered ? { not_delivered_confirmed: true, historical_allocation_confirmed: true, unit_evidence: reviewedReturn.unitEvidence, physical_stock_movement: false, refund_recorded: false } : {}),
        review_key: reviewedReturn.reviewKey } : {}),
    },
  }]);
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return { entryId: entry.id, sourceDocumentId, folio: document.folio, amountClp, status: "posted", existing: false };
}

async function postBankTransaction(
  rest: RestClient,
  profile: Profile,
  transaction: JsonRecord,
  stageAmountClp: number,
  periods: JsonRecord[],
  bankLedgerById: Map<string, string>,
  accounts: Map<string, string>,
) {
  const amount = Math.round(Math.abs(stageAmountClp) * 10000) / 10000;
  if (amount <= 0) throw new Error("El movimiento bancario no tiene monto pendiente válido.");
  const incoming = numeric(transaction.amount_clp) > 0;
  const bankAccount = bankLedgerById.get(String(transaction.bank_account_id || ""));
  if (!bankAccount) throw new Error("La cuenta bancaria no tiene cuenta contable asociada.");
  const suspense = postingAccount(accounts, incoming ? "suspense_liability" : "suspense_asset");
  const evidence = {
    bank_transaction_id: transaction.id,
    bank_account_id: transaction.bank_account_id,
    import_batch_id: transaction.import_batch_id || null,
    operation_number: transaction.operation_number || null,
    bank_description: transaction.description || null,
  };
  const lines = incoming
    ? [
      { accountId: bankAccount, debit: amount, credit: 0, description: "Ingreso bancario pendiente de clasificar", metadata: evidence },
      { accountId: suspense, debit: 0, credit: amount, description: "Contrapartida transitoria de ingreso bancario", metadata: evidence },
    ]
    : [
      { accountId: suspense, debit: amount, credit: 0, description: "Contrapartida transitoria de egreso bancario", metadata: evidence },
      { accountId: bankAccount, debit: 0, credit: amount, description: "Egreso bancario pendiente de clasificar", metadata: evidence },
    ];
  await postAutomatedEntry(rest, profile, {
    entityId: String(transaction.entity_id),
    periodId: periodForDate(periods, String(transaction.transaction_date)),
    date: String(transaction.transaction_date),
    description: `Movimiento bancario pendiente: ${String(transaction.description || "Sin descripción")}`.slice(0, 500),
    reference: String(transaction.operation_number || transaction.reference || transaction.id),
    sourceType: "SYSTEM",
    sourceDocumentId: null,
    idempotencyKey: `bank-transaction:${transaction.id}`,
    currency: String(transaction.currency || "CLP"),
    exchangeRate: Math.max(numeric(transaction.exchange_rate), 1),
    lines,
  });
}

async function receiptTargets(rest: RestClient, reconciliation: JsonRecord) {
  const entity = requiredUuid(reconciliation.entity_id);
  const [links, checks, adjustments] = await Promise.all([
    selectAllRows(rest, `accounting_reconciliation_links?select=target_type,target_id,allocated_amount_clp&reconciliation_id=eq.${requiredUuid(reconciliation.id)}&order=id.asc`),
    selectAllRows(rest, `accounting_checks?select=id,receivable_id,metadata&entity_id=eq.${entity}&order=id.asc`),
    selectRows(rest, `accounting_journal_entries?select=entry_date&entity_id=eq.${entity}&idempotency_key=like.facto-current-state:*&status=in.(posted,reversed)&order=entry_date.desc&limit=1`),
  ]);
  if (!links.length || links.some(l => l.target_type !== "receivable")
    || links.reduce((n,l) => n + Number(l.allocated_amount_clp), 0) !== Number(reconciliation.matched_amount_clp))
    throw new HttpError(409, "La conciliación no tiene un desglose exclusivo de Clientes.");
  const ids = links.map(l => requiredUuid(l.target_id));
  const targets = await selectAllRows(rest, `accounting_receivables?select=*&entity_id=eq.${entity}&id=in.(${ids.join(",")})&order=id.asc`);
  if (targets.length !== links.length) throw new HttpError(409, "Hay vínculos incompletos o duplicados.");
  try { assertReceiptScope(targets, checks, String(adjustments[0]?.entry_date || "") || null); }
  catch (error) { throw new HttpError(409, (error as Error).message); }
  return targets;
}

async function reviewedReceipts(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const batchId = requiredUuid(payload.batchId);
  const preview = payload.preview === true && payload.confirmed === undefined && payload.reviewKey === undefined;
  const confirm = payload.confirmed === true && payload.preview === undefined
    && typeof payload.reviewKey === "string" && /^[a-f0-9]{64}$/.test(payload.reviewKey);
  if (!preview && !confirm) throw new HttpError(400, "Revisa el lote antes de confirmarlo.");
  const { compared } = await readReceivablesControl(rest, entityId);
  if (!compared || compared.batchId !== batchId)
    throw new HttpError(409, "El corte de Facto no coincide. Actualiza la cartera.");
  // The private function owns the reviewed manifest. Never accept amounts, targets or an actor from the client.
  try {
    return await rpc(rest, "accounting_reviewed_receipts", {
      p_entity: entityId, p_actor: profile.id, p_batch: batchId, p_key: preview ? null : payload.reviewKey,
    });
  } catch {
    throw new HttpError(409, preview
      ? "No hay un lote vigente con todos los respaldos verificados."
      : "No se pudo comprobar el resultado. Actualiza el mayor y revisa los asientos antes de repetir.");
  }
}

async function reviewConfirmedReceipt(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const id = requiredUuid(payload.reconciliationId);
  const [rec] = await selectRows(rest, `accounting_reconciliations?select=*,accounting_bank_transactions!inner(*)&id=eq.${id}&entity_id=eq.${entityId}&accounting_bank_transactions.entity_id=eq.${entityId}&status=eq.confirmed`);
  if (!rec) throw new HttpError(409, "No se encontró la conciliación confirmada.");
  const bank = asObject(rec.accounting_bank_transactions);
  const transactionId = requiredUuid(bank.id);
  const targets = await receiptTargets(rest, rec);
  if (targets.length !== 1) throw new HttpError(409, "Revisar aparte los cobros repartidos.");
  const target = targets[0];
  const source = requiredUuid(target.source_document_id);
  const key = "bank-reconciliation:" + id;
  const journal = `accounting_journal_entries?select=id,entry_number,entry_date,status,currency,idempotency_key,source_document_id,accounting_journal_lines(account_id,debit_clp,credit_clp)&entity_id=eq.${entityId}`;
  const [context, control, allocations, transactions, documents, entries, acct, siblings] = await Promise.all([
    postingContext(rest, entityId),
    readReceivablesControl(rest, entityId),
    selectAllRows(rest, `accounting_receivable_allocations?select=*&or=(receivable_id.eq.${target.id},bank_transaction_id.eq.${transactionId})&status=eq.confirmed&order=id.asc`),
    selectRows(rest, `accounting_reconciliations?select=id&bank_transaction_id=eq.${transactionId}&status=eq.confirmed`),
    selectRows(rest, `accounting_source_documents?select=id,folio,issued_on,total_clp,counterpart_tax_id&entity_id=eq.${entityId}&id=eq.${source}&source_type=eq.FACTO&data_quality=eq.validated&status=neq.voided&document_type=eq.sales_invoice&currency=eq.CLP`),
    selectAllRows(rest, `${journal}&or=(source_document_id.eq.${source},idempotency_key.in.("bank-transaction:${transactionId}","${key}"))&order=id.asc`),
    selectRows(rest, `accounting_accounts?select=id,code,classification&entity_id=eq.${entityId}&active=eq.true&allows_posting=eq.true&classification=in.(suspense_liability,receivables)`),
    selectAllRows(rest, `accounting_source_documents?select=folio,document_type,refs:raw_payload->references,total_clp,counterpart_tax_id&entity_id=eq.${entityId}&source_type=eq.FACTO&status=neq.voided&document_type=in.(sales_invoice,sales_credit_note)&order=id.asc`),
  ]);
  const doc = documents[0];
  const normalize = (v: unknown) => String(v || "").replace(/[^0-9k]/gi, "").toUpperCase();
  const sameIdentity = (row: JsonRecord) => normalize(row.counterpart_tax_id) === normalize(target.customer_tax_id);
  if (!doc || !sameIdentity(doc) || doc.folio !== target.document_number || doc.issued_on !== target.issued_on
    || String(target.issued_on) < control.from || target.status !== "paid"
    || Number(doc.total_clp) !== Number(target.original_amount_clp)
    || siblings.filter(s => s.document_type === "sales_invoice" && sameIdentity(s) && Number(s.total_clp) === Number(doc.total_clp)).length !== 1
    || siblings.some(s => s.document_type === "sales_credit_note" && Array.isArray(s.refs) && s.refs.some(ref => String(asObject(ref).reference_number) === doc.folio)))
    throw new HttpError(409, "La factura no es única o presenta notas relacionadas. Revisar por separado.");
  if (!control.compared || target.reported_source_batch_id !== control.compared.batchId || !control.issues.some(i => i.reconciliationId === id && i.id === source)
    || allocations.length !== 1 || transactions.length !== 1 || transactions[0].id !== id || acct.length !== 2
    || entries.some(j => j.idempotency_key === key) || bank.transaction_date !== allocations[0].allocated_on)
    throw new HttpError(409, "No se verificó un único cobro pendiente con corte Facto completo.");
  const accounts = { client: postingAccount(context.accounts, "receivables"), suspense: postingAccount(context.accounts, "suspense_liability"),
    bank: context.bankLedgerById.get(String(bank.bank_account_id)) || "" };
  const invoice = entries.filter(j => j.source_document_id === source && Array.isArray(j.accounting_journal_lines)
    && j.accounting_journal_lines.some(l => asObject(l).account_id === accounts.client));
  const stage = entries.filter(j => j.idempotency_key === "bank-transaction:" + transactionId);
  if (invoice.length !== 1 || stage.length !== 1) throw new HttpError(409, "Revisar cargos, banco y reversas antes de aplicar.");
  let preview;
  try { preview = receiptReview(rec, target, allocations[0], invoice[0], stage[0], Number(rec.matched_amount_clp), accounts, control.compared.cutoff); }
  catch (error) { throw new HttpError(409, (error as Error).message); }
  const periodId = periodForDate(context.periods.filter(p => p.status === "open"), preview.date);
  const debit = acct.find(a => a.id === accounts.suspense)?.code;
  const credit = acct.find(a => a.id === accounts.client)?.code;
  if (!debit || !credit) throw new HttpError(409, "Faltan las cuentas de contrapartida.");
  const reviewKey = JSON.stringify([preview.reviewKey, periodId, debit, credit]);
  if (payload.preview === true) return { preview: { ...preview, reviewKey, debit, credit } };
  if (payload.confirmed !== true || payload.reviewKey !== reviewKey)
    throw new HttpError(409, "El respaldo cambió. Vuelve a revisar el cobro.");
  const saved = await postAutomatedEntry(rest, profile, {
    entityId, periodId, date: preview.date, sourceType: "SYSTEM", currency: "CLP", exchangeRate: 1,
    description: "Aplicación de cobro bancario conciliado / Factura " + preview.folio, reference: id,
    sourceDocumentId: source, idempotencyKey: key,
    lines: [postingLine(context.accounts, "suspense_liability", preview.amount, 0, "Liberación de ingreso bancario transitorio"),
      postingLine(context.accounts, "receivables", 0, preview.amount, "Cobro de factura " + preview.folio)],
  });
  const [posted] = await selectRows(rest, `${journal}&id=eq.${saved.id}&status=eq.posted`);
  const lines = posted?.accounting_journal_lines;
  if (posted?.entry_date !== preview.date || posted.source_document_id !== source || !Array.isArray(lines) || lines.length !== 2
    || !lines.some(l => l.account_id === accounts.suspense && Number(l.debit_clp) === preview.amount && Number(l.credit_clp) === 0)
    || !lines.some(l => l.account_id === accounts.client && Number(l.credit_clp) === preview.amount && Number(l.debit_clp) === 0))
    throw new HttpError(409, "No se pudo comprobar el asiento. Revisa el mayor antes de repetir.");
  return { entryNumber: posted.entry_number, amount: preview.amount, folio: preview.folio };
}

async function postConfirmedReconciliation(
  rest: RestClient,
  profile: Profile,
  reconciliation: JsonRecord,
  periods: JsonRecord[],
  bankLedgerById: Map<string, string>,
  accounts: Map<string, string>,
) {
  const transaction = asObject(reconciliation.accounting_bank_transactions);
  const amount = Math.round(numeric(reconciliation.matched_amount_clp) * 10000) / 10000;
  if (amount <= 0) throw new Error("La conciliación no tiene monto válido.");
  const incoming = numeric(transaction.amount_clp) > 0;
  const bankAccount = bankLedgerById.get(String(transaction.bank_account_id || ""));
  if (!bankAccount) throw new Error("La cuenta bancaria no tiene cuenta contable asociada.");
  if (incoming) {
    const targets = await receiptTargets(rest, reconciliation);
    if (targets.some(t => t.reported_source_batch_id && Number(t.reported_paid_amount_clp) > 0
      && (Number(t.reported_balance_clp) === 0 || Number(t.reported_paid_amount_clp) !== Number(t.paid_amount_clp))))
      throw new Error("Hay abonos reportados en Facto. Revisar la imputación individual en Por cobrar.");
  }
  const staged = (await selectRows(rest,
    `accounting_journal_entries?select=id,status&entity_id=eq.${reconciliation.entity_id}&idempotency_key=eq.${encodeURIComponent(`bank-transaction:${transaction.id}`)}&limit=1`,
  ))[0];
  if (staged && staged.status !== "posted") throw new Error("El asiento bancario no está vigente. Revisar antes de aplicar.");
  const counterpart = postingAccount(accounts, incoming ? "receivables" : "payables");
  const lines = staged
    ? incoming
      ? [
        postingLine(accounts, "suspense_liability", amount, 0, "Liberación de ingreso bancario transitorio"),
        { accountId: counterpart, debit: 0, credit: amount, description: "Cobro de cuenta por cobrar" },
      ]
      : [
        { accountId: counterpart, debit: amount, credit: 0, description: "Pago de cuenta por pagar" },
        postingLine(accounts, "suspense_asset", 0, amount, "Liberación de egreso bancario transitorio"),
      ]
    : incoming
    ? [
      { accountId: bankAccount, debit: amount, credit: 0, description: "Ingreso bancario conciliado" },
      { accountId: counterpart, debit: 0, credit: amount, description: "Cobro de cuenta por cobrar" },
    ]
    : [
      { accountId: counterpart, debit: amount, credit: 0, description: "Pago de cuenta por pagar" },
      { accountId: bankAccount, debit: 0, credit: amount, description: "Egreso bancario conciliado" },
    ];
  await postAutomatedEntry(rest, profile, {
    entityId: String(reconciliation.entity_id),
    periodId: periodForDate(periods, String(transaction.transaction_date)),
    date: String(transaction.transaction_date),
    description: staged
      ? incoming ? "Aplicación de cobro bancario conciliado" : "Aplicación de pago bancario conciliado"
      : incoming ? "Cobro bancario conciliado" : "Pago bancario conciliado",
    reference: String(transaction.operation_number || transaction.reference || reconciliation.id),
    sourceType: "SYSTEM",
    sourceDocumentId: null,
    idempotencyKey: `bank-reconciliation:${reconciliation.id}`,
    currency: String(transaction.currency || "CLP"),
    exchangeRate: Math.max(numeric(transaction.exchange_rate), 1),
    lines,
  });
}

async function postBankBalanceAdjustments(
  rest: RestClient,
  profile: Profile,
  entityId: string,
  transactions: JsonRecord[],
  periods: JsonRecord[],
  bankLedgerById: Map<string, string>,
  accounts: Map<string, string>,
) {
  if (!transactions.length) return 0;
  // A closing row can be a duplicate, or the first line of a descending export.
  // Use the same complete, confirmed statement as the balances panel.
  const batches = await selectAllRows(rest,
    `accounting_import_batches?select=id,row_count,created_at,summary&entity_id=eq.${entityId}&source_type=in.(BANCO_ESTADO,SCOTIABANK,MERCADO_PAGO)&status=eq.imported&error_count=eq.0&order=created_at.desc,id.desc`,
  );
  const bankIds = new Set(transactions.map(row => row.bank_account_id));
  const relevant = batches.filter(batch => bankIds.has(asObject(batch.summary).bank_account_id));
  const { closingRows } = await readStatementClosings(query => selectAllRows(rest, query), relevant, transactions);
  let posted = 0;
  for (const closing of closingRows) {
    const bankId = String(closing.bank_account_id);
    const bankAccount = bankLedgerById.get(bankId);
    // A per-account balance cannot be compared with a shared general ledger.
    if (!bankAccount || [...bankLedgerById.values()].filter(id => id === bankAccount).length !== 1) continue;
    const bankRows = transactions.filter(row => row.bank_account_id === bankId);
    const date = String(closing.transaction_date);
    if (!bankRows.length || bankRows.some(row => String(row.transaction_date) > date ||
      (row.transaction_date === date && row.import_batch_id !== closing.import_batch_id))) continue;
    const matches = bankRows.filter(row => row.import_batch_id === closing.import_batch_id &&
      row.transaction_date === date && row.currency === closing.currency &&
      Number(asObject(row.metadata).source_row) === Number(closing.row_number) &&
      row.balance != null && row.balance !== "" && Number(row.balance) === Number(closing.balance) &&
      Number(row.amount) === Number(closing.amount) && Number(row.exchange_rate) === Number(closing.exchange_rate));
    if (matches.length !== 1) continue;
    const transaction = matches[0];
    const idempotencyKey = `bank-statement-balance:v2:${bankId}:${transaction.id}`;
    const existing = await selectRows(rest,
      `accounting_journal_entries?select=id&entity_id=eq.${entityId}&entry_date=eq.${date}&idempotency_key=like.bank-statement-balance:v2:${bankId}:*&limit=1`,
    );
    if (existing[0]) continue;
    const statementDate = String(transaction.transaction_date || "");
    const lines = await selectAllRows(rest,
      `accounting_journal_lines?select=id,debit_clp,credit_clp,accounting_journal_entries!inner(entry_date,status,entity_id)&account_id=eq.${bankAccount}&accounting_journal_entries.entity_id=eq.${entityId}&accounting_journal_entries.status=in.(posted,reversed)&accounting_journal_entries.entry_date=lte.${statementDate}&order=id.asc`,
    );
    const ledgerBalance = lines.reduce((sum, line) => sum + numeric(line.debit_clp) - numeric(line.credit_clp), 0);
    const statementBalance = Math.round(numeric(transaction.balance) * Math.max(numeric(transaction.exchange_rate), 1) * 10000) / 10000;
    const difference = Math.round((statementBalance - ledgerBalance) * 10000) / 10000;
    if (Math.abs(difference) < 0.5) continue;
    const pendingAsset = accounts.has("bank_balance_pending_asset") ? "bank_balance_pending_asset" : "suspense_asset";
    const pendingLiability = accounts.has("bank_balance_pending_liability") ? "bank_balance_pending_liability" : "suspense_liability";
    const evidence = { bank_transaction_id: transaction.id, bank_account_id: bankId, statement_balance_clp: statementBalance, previous_ledger_balance_clp: ledgerBalance };
    const adjustmentLines = difference > 0
      ? [
        { accountId: bankAccount, debit: difference, credit: 0, description: "Control contra saldo final de cartola", metadata: evidence },
        { ...postingLine(accounts, pendingLiability, 0, difference, "Movimientos bancarios anteriores pendientes de respaldar"), metadata: evidence },
      ]
      : [
        { ...postingLine(accounts, pendingAsset, Math.abs(difference), 0, "Movimientos bancarios anteriores pendientes de respaldar"), metadata: evidence },
        { accountId: bankAccount, debit: 0, credit: Math.abs(difference), description: "Control contra saldo final de cartola", metadata: evidence },
      ];
    await postAutomatedEntry(rest, profile, {
      entityId,
      periodId: periodForDate(periods, statementDate),
      date: statementDate,
      description: "Control de saldo contra última cartola importada",
      reference: String(transaction.operation_number || transaction.reference || transaction.id),
      sourceType: "SYSTEM",
      sourceDocumentId: null,
      sourceModule: "bank_statement_control",
      idempotencyKey,
      currency: String(transaction.currency || "CLP"),
      exchangeRate: Math.max(numeric(transaction.exchange_rate), 1),
      lines: adjustmentLines,
    });
    posted += 1;
  }
  return posted;
}

async function postAutomatedEntry(rest: RestClient, profile: Profile, input: {
  entityId: string;
  periodId: string;
  date: string;
  description: string;
  reference: string;
  sourceType: string;
  sourceDocumentId: string | null;
  sourceModule?: string;
  idempotencyKey: string;
  currency: string;
  exchangeRate: number;
  lines: Array<{ accountId: string; debit: number; credit: number; description: string; metadata?: JsonRecord }>;
}) {
  const existing = await selectRows(rest, `accounting_journal_entries?select=id,status&entity_id=eq.${input.entityId}&idempotency_key=eq.${encodeURIComponent(input.idempotencyKey)}&limit=1`);
  if (existing[0]) return existing[0];
  const debit = input.lines.reduce((sum, line) => sum + line.debit, 0);
  const credit = input.lines.reduce((sum, line) => sum + line.credit, 0);
  if (debit <= 0 || Math.abs(debit - credit) > 0.0001) throw new Error("El asiento automático quedó descuadrado.");
  const entry = (await insertRows(rest, "accounting_journal_entries", [{
    entity_id: input.entityId,
    period_id: input.periodId,
    entry_date: input.date,
    description: input.description,
    reference: input.reference,
    source_type: input.sourceType,
    source_document_id: input.sourceDocumentId,
    source_module: input.sourceModule || "accounting_automation",
    idempotency_key: input.idempotencyKey,
    currency: validCurrency(input.currency) || "CLP",
    exchange_rate: input.exchangeRate,
    status: "validated",
    created_by: profile.id,
  }]))[0];
  try {
    await insertRows(rest, "accounting_journal_lines", input.lines.map((line, index) => ({
      entry_id: entry.id,
      line_number: index + 1,
      account_id: line.accountId,
      description: line.description,
      debit_clp: line.debit,
      credit_clp: line.credit,
      currency: validCurrency(input.currency) || "CLP",
      exchange_rate: input.exchangeRate,
      metadata: { automated: true, policy: "verified_source", ...(line.metadata || {}) },
    })));
    await rpc(rest, "accounting_post_journal_entry", { p_entry_id: entry.id });
    return entry;
  } catch (error) {
    await deleteRows(rest, "accounting_journal_lines", `entry_id=eq.${entry.id}`).catch(() => undefined);
    await deleteRows(rest, "accounting_journal_entries", `id=eq.${entry.id}`).catch(() => undefined);
    throw error;
  }
}

function postingLine(accounts: Map<string, string>, classification: string, debit: number, credit: number, description: string) {
  return { accountId: postingAccount(accounts, classification), debit, credit, description };
}

function postingAccount(accounts: Map<string, string>, classification: string) {
  const id = accounts.get(classification);
  if (!id) throw new Error(`Falta una cuenta contable activa para ${classification}.`);
  return id;
}

function periodForDate(periods: JsonRecord[], value: string) {
  const period = periods.find((row) => value >= String(row.starts_on) && value <= String(row.ends_on));
  if (!period) throw new Error(`No existe un período abierto para ${value}.`);
  return String(period.id);
}

function signedDocumentAmount(document: JsonRecord) {
  const amount = numeric(document.total_clp);
  return String(document.document_type || "").includes("credit_note") ? -amount : amount;
}

function checkSettlementLines(
  accounts: Map<string, string>,
  bankLedgerAccount: string | undefined,
  staged: boolean,
  depositAmount: number,
  checkAmount: number,
) {
  const lines = staged
    ? [postingLine(accounts, "suspense_liability", depositAmount, 0, "Liberación de depósito de cheque identificado")]
    : [{
      accountId: bankLedgerAccount || postingAccount(accounts, "bank_bancoestado_clp"),
      debit: depositAmount,
      credit: 0,
      description: "Depósito de cheque en BancoEstado",
    }];
  lines.push(postingLine(accounts, "checks_portfolio", 0, checkAmount, "Cheque cobrado en BancoEstado"));
  const difference = Math.round((depositAmount - checkAmount) * 10000) / 10000;
  if (difference > 0.005) {
    lines.push(postingLine(accounts, "other_income", 0, difference, "Diferencia positiva documentada entre depósito y cheque"));
  } else if (difference < -0.005) {
    lines.push(postingLine(accounts, "bank_fees", -difference, 0, "Diferencia negativa documentada entre depósito y cheque"));
  }
  return lines;
}

async function reviewDepositGroup(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entity = requiredUuid(payload.entityId);
  const preview = payload.preview === true && payload.confirmed === undefined && payload.reviewKey === undefined;
  const confirm = payload.confirmed === true && payload.preview === undefined &&
    typeof payload.reviewKey === "string" && /^[a-f0-9]{64}$/.test(payload.reviewKey);
  const ids = Array.isArray(payload.checkIds) ? payload.checkIds.map(id => requiredUuid(id)) : [];
  if ((!preview && !confirm) || ids.length < 2 || ids.length > 20 || new Set(ids).size !== ids.length ||
      typeof payload.evidence !== "string" || payload.evidence.trim().length < 8 || payload.evidence.length > 240)
    throw new HttpError(400, "Revisa los cheques y el respaldo del depósito.");
  const link = asObject(payload.prior);
  const prior = payload.prior === undefined ? null : {
    checkId: requiredUuid(link.checkId), manualId: requiredUuid(link.manualId), advanceId: requiredUuid(link.advanceId),
  };
  const sales = prior ? (await readReceivablesControl(rest, entity)).compared?.batchId : null;
  if (prior && (!sales || !ids.includes(prior.checkId))) throw new HttpError(409, "Verifica el corte de Clientes y el cheque manual.");
  const params = {
    p_entity: entity, p_actor: profile.id, p_batch: requiredUuid(payload.batchId), p_checks: ids,
    p_deposit: requiredUuid(payload.transactionId), p_proof: payload.evidence.trim(),
    p_prior: prior, p_sales: sales ?? null, p_key: preview ? null : payload.reviewKey,
  };
  let result: JsonRecord;
  try {
    result = asObject(await rpc(rest, "accounting_review_check_deposit", params));
  } catch {
    throw new HttpError(409, "Depósito sin verificar. Actualiza Cheques y revisa el mayor antes de repetir.");
  }
  if (result.blocked) throw new HttpError(409, String(result.blocked));
  if (result.applied !== confirm || (preview && !result.reviewKey) || (confirm && !result.entryNumber))
    throw new HttpError(409, "Resultado no confirmado. Revisa los asientos antes de repetir.");
  return result;
}

async function reviewFactoCheck(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entity = requiredUuid(payload.entityId);
  const preview = payload.preview === true && payload.confirmed === undefined && payload.reviewKey === undefined;
  const confirm = payload.confirmed === true && payload.preview === undefined &&
    typeof payload.reviewKey === "string" && /^[a-f0-9]{64}$/.test(payload.reviewKey);
  const receipt = payload.kind === "receipt";
  const historical = payload.historical === true;
  if (historical ? receipt || typeof payload.replacement !== "boolean" : payload.replacement !== undefined)
    throw new HttpError(400, "Indica si el abono histórico reemplaza al cheque.");
  const split = payload.partialDeposit === undefined ? null : asObject(payload.partialDeposit);
  if (split && (!historical || payload.replacement !== false ||
      typeof split.operation !== "string" || !split.operation.trim() || split.operation.length > 80 ||
      typeof split.remainder !== "number" || !Number.isSafeInteger(split.remainder) || split.remainder <= 0))
    throw new HttpError(400, "Revisa la operación y el excedente del depósito histórico.");
  if ((!preview && !confirm) || (!receipt && payload.kind !== "deposit") ||
      (receipt ? payload.transactionId !== undefined : payload.receivedOn !== undefined) ||
      typeof payload.evidence !== "string" || payload.evidence.trim().length < 8 || payload.evidence.length > 240)
    throw new HttpError(400, "Revisa el cheque y la referencia del comprobante.");
  const check = requiredUuid(payload.checkId);
  const batch = requiredUuid(payload.batchId);
  const received = receipt ? requiredDate(payload.receivedOn) : null;
  const deposit = receipt ? null : requiredUuid(payload.transactionId);
  const compared = receipt ? (await readReceivablesControl(rest, entity)).compared : null;
  if (receipt && !compared?.batchId) throw new HttpError(409, "Falta un corte completo y verificado de cuentas por cobrar.");
  let result: JsonRecord;
  try {
    result = asObject(await rpc(rest, historical ? "accounting_review_legacy_check" : "accounting_review_facto_check", {
      p_entity: entity, p_actor: profile.id, p_batch: batch, p_check: check,
      ...(historical ? { p_replacement: payload.replacement, ...(split ? { p_split: split } : {}) }
        : { p_sales: compared?.batchId ?? null, p_received: received }),
      p_deposit: deposit, p_evidence: payload.evidence.trim(), p_key: preview ? null : payload.reviewKey,
    }));
  } catch {
    throw new HttpError(409, "No se pudo verificar la operación. Actualiza Cheques y revisa el mayor antes de repetir.");
  }
  if (result.blocked) throw new HttpError(409, String(result.blocked));
  if (result.applied !== confirm || (preview && !result.reviewKey) || (confirm && !result.entryNumber))
    throw new HttpError(409, "Resultado no confirmado. Actualiza el mayor antes de continuar.");
  return result;
}

async function settleFactoChecks(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const [batches, sourceDocuments, receivables, periods, accountRows, bankAccounts] = await Promise.all([
    selectAllRows(rest, `accounting_import_batches?select=*&entity_id=eq.${entityId}&source_type=eq.CHECKS&order=created_at.asc`),
    selectAllRows(rest, `accounting_source_documents?select=*&entity_id=eq.${entityId}&source_type=eq.FACTO`),
    selectAllRows(rest, `accounting_receivables?select=*&entity_id=eq.${entityId}`),
    selectAllRows(rest, `accounting_periods?select=*&entity_id=eq.${entityId}&order=starts_on.asc`),
    selectAllRows(rest, `accounting_accounts?select=id,classification&entity_id=eq.${entityId}&active=eq.true&allows_posting=eq.true`),
    selectAllRows(rest, `accounting_bank_accounts?select=id,institution,ledger_account_id&entity_id=eq.${entityId}&active=eq.true`),
  ]);
  if (!batches.length) throw new HttpError(409, "No hay una planilla de cheques Facto respaldada.");
  // The import's Fecha is the instrument date, not evidence of receipt.
  if (batches.some(batch => batch.import_profile === "facto_checks_banco_estado"))
    throw new HttpError(409, "Los cheques Facto requieren revisión individual desde Cheques. No se procesaron lotes históricos.");
  const openingReceivables = new Map<string, JsonRecord>();
  for (const batch of batches) {
    const rows = await selectAllRows(rest, `accounting_import_rows?select=*&batch_id=eq.${batch.id}&order=row_number.asc`);
    const ensured = await ensureFactoCheckOpeningReceivables(
      rest,
      entityId,
      batch,
      rows,
      sourceDocuments,
      receivables,
    );
    for (const item of ensured) openingReceivables.set(String(asObject(item.receivable).id), item);
    await consolidateFactoCheckRows(rest, entityId, String(batch.id), rows, sourceDocuments, receivables);
  }

  const accounts = new Map(accountRows.map((row) => [String(row.classification), String(row.id)]));
  const bankLedgerById = new Map(bankAccounts.map((row) => [String(row.id), String(row.ledger_account_id || "")]));
  for (const item of openingReceivables.values()) {
    const receivable = asObject(item.receivable);
    const source = asObject(item.source);
    const amount = numeric(item.amount_clp);
    await postAutomatedEntry(rest, profile, {
      entityId,
      periodId: periodForDate(periods, "2026-01-01"),
      date: "2026-01-01",
      description: `Saldo inicial cuenta por cobrar Facto ${String(receivable.document_number)}`,
      reference: String(receivable.document_number || receivable.id),
      sourceType: "EXCEL",
      sourceDocumentId: String(source.id),
      idempotencyKey: `facto-check-opening:${receivable.id}`,
      currency: "CLP",
      exchangeRate: 1,
      lines: [
        postingLine(accounts, "receivables", amount, 0, "Saldo por cobrar anterior a 2026 respaldado por Facto"),
        postingLine(accounts, "retained_earnings", 0, amount, "Contrapartida de apertura; no es venta del ejercicio 2026"),
      ],
    });
  }
  const checks = await selectAllRows(rest, `accounting_checks?select=*&entity_id=eq.${entityId}&source_business_key=not.is.null&order=received_on.asc`);
  const receivableMap = new Map(receivables.map((row) => [String(row.id), { ...row }]));
  const existingAllocations = await selectAllRows(rest,
    `accounting_receivable_allocations?select=*&check_id=not.is.null&status=eq.confirmed`,
  );
  const allocationKeys = new Set(existingAllocations.map((row) => `${row.check_id}|${row.receivable_id}`));
  const checkReceiptTotals = new Map<string, number>();
  for (const allocation of existingAllocations) {
    const checkId = String(allocation.check_id || "");
    checkReceiptTotals.set(checkId, (checkReceiptTotals.get(checkId) || 0) + numeric(allocation.amount_clp));
  }
  let allocationsCreated = 0;
  let receivablesAppliedClp = 0;
  const allocationWarnings: JsonRecord[] = [];

  for (const check of checks) {
    const metadata = asObject(check.metadata);
    const allocations = Array.isArray(metadata.allocations) ? metadata.allocations.map(asObject) : [];
    for (const allocation of allocations) {
      const receivableId = String(allocation.receivable_id || "");
      const receivable = receivableMap.get(receivableId);
      if (!receivable) {
        allocationWarnings.push({ checkId: check.id, document: allocation.source_document_number, warning: "Documento Facto no vinculado." });
        continue;
      }
      const allocationKey = `${check.id}|${receivableId}`;
      if (allocationKeys.has(allocationKey)) continue;
      const requested = Math.round(numeric(allocation.amount_clp) * 10000) / 10000;
      const balance = Math.max(numeric(receivable.original_amount_clp) - numeric(receivable.paid_amount_clp), 0);
      const applied = Math.min(requested, balance);
      if (applied <= 0.005) continue;
      const entry = await postAutomatedEntry(rest, profile, {
        entityId,
        periodId: periodForDate(periods, String(check.received_on)),
        date: String(check.received_on),
        description: `Recepción cheque Facto ${String(check.check_number)} para documento ${String(receivable.document_number)}`,
        reference: String(check.check_number || check.id),
        sourceType: "FACTO",
        sourceDocumentId: String(receivable.source_document_id || "") || null,
        idempotencyKey: `facto-check-receivable:${check.id}:${receivableId}`,
        currency: "CLP",
        exchangeRate: 1,
        lines: [
          postingLine(accounts, "checks_portfolio", applied, 0, "Cheque recibido y pendiente de respaldo bancario"),
          postingLine(accounts, "receivables", 0, applied, "Aplicación a cuenta por cobrar"),
        ],
      });
      await insertRows(rest, "accounting_receivable_allocations", [{
        receivable_id: receivableId,
        check_id: check.id,
        journal_entry_id: entry.id,
        amount_clp: applied,
        allocated_on: check.received_on,
        status: "confirmed",
        created_by: profile.id,
      }]);
      const paid = numeric(receivable.paid_amount_clp) + applied;
      const original = numeric(receivable.original_amount_clp);
      await patchRows(rest, "accounting_receivables", `id=eq.${receivableId}`, {
        paid_amount_clp: paid,
        status: paid >= original - 0.5 ? "paid" : paid > 0 ? "partial" : receivable.status,
        updated_at: new Date().toISOString(),
      });
      receivable.paid_amount_clp = paid;
      receivable.status = paid >= original - 0.5 ? "paid" : "partial";
      allocationKeys.add(allocationKey);
      checkReceiptTotals.set(String(check.id), (checkReceiptTotals.get(String(check.id)) || 0) + applied);
      allocationsCreated += 1;
      receivablesAppliedClp += applied;
    }
  }

  // The REST workflow above spans multiple requests. If a previous execution
  // inserted an allocation and stopped before updating the receivable, rebuild
  // the operational paid amount from every confirmed allocation. Never lower a
  // pre-existing amount because older/manual evidence may not have an allocation.
  const confirmedReceivableAllocations = await selectAllRows(rest,
    "accounting_receivable_allocations?select=receivable_id,amount_clp&status=eq.confirmed",
  );
  const confirmedAllocationTotals = new Map<string, number>();
  for (const allocation of confirmedReceivableAllocations) {
    const receivableId = String(allocation.receivable_id || "");
    if (!receivableMap.has(receivableId)) continue;
    confirmedAllocationTotals.set(
      receivableId,
      (confirmedAllocationTotals.get(receivableId) || 0) + numeric(allocation.amount_clp),
    );
  }
  for (const [receivableId, allocated] of confirmedAllocationTotals) {
    const receivable = receivableMap.get(receivableId)!;
    const currentPaid = numeric(receivable.paid_amount_clp);
    if (allocated <= currentPaid + 0.005) continue;
    const original = numeric(receivable.original_amount_clp);
    await patchRows(rest, "accounting_receivables", `id=eq.${receivableId}`, {
      paid_amount_clp: allocated,
      status: allocated >= original - 0.5 ? "paid" : "partial",
      updated_at: new Date().toISOString(),
    });
    receivable.paid_amount_clp = allocated;
    receivable.status = allocated >= original - 0.5 ? "paid" : "partial";
  }

  // Recover a previous run that created the reconciliation link but stopped
  // before updating the cheque or the bank transaction. This keeps retries
  // idempotent across the multi-request REST workflow.
  const checkIds = new Set(checks.map((row) => String(row.id)));
  const existingCheckLinks = (await selectAllRows(rest,
    "accounting_reconciliation_links?select=id,target_id,reconciliation_id,target_reference,allocated_amount_clp&target_type=eq.check",
  )).filter((row) => checkIds.has(String(row.target_id || "")));
  const existingReconciliationIds = [...new Set(existingCheckLinks.map((row) => String(row.reconciliation_id || "")).filter(Boolean))];
  const existingCheckReconciliations = existingReconciliationIds.length
    ? await selectAllRows(rest,
      `accounting_reconciliations?select=id,bank_transaction_id,status&entity_id=eq.${entityId}&id=in.(${existingReconciliationIds.join(",")})`,
    )
    : [];
  const allReconciliationById = new Map(existingCheckReconciliations.map((row) => [String(row.id), row]));
  const reconciliationById = new Map(existingCheckReconciliations
    .filter((row) => String(row.status) === "confirmed")
    .map((row) => [String(row.id), row]));
  const recoveredBankTransactionIds = [...new Set(existingCheckLinks
    .map((link) => reconciliationById.get(String(link.reconciliation_id || "")))
    .map((row) => String(row?.bank_transaction_id || ""))
    .filter(Boolean))];
  const recoveredBankTransactions = recoveredBankTransactionIds.length
    ? await selectAllRows(rest,
      `accounting_bank_transactions?select=id,transaction_date&entity_id=eq.${entityId}&id=in.(${recoveredBankTransactionIds.join(",")})`,
    )
    : [];
  const recoveredTransactionById = new Map(recoveredBankTransactions.map((row) => [String(row.id), row]));
  // Never relabel reviewed groups or historical replacements as ordinary deposits.
  const groupIds = new Set(checks.map(row => String(asObject(row.metadata).deposit_group ||
    asObject(row.metadata).legacy_reconciliation || "")).filter(Boolean));
  const groupedTransactions = new Set(existingCheckReconciliations
    .filter(row => groupIds.has(String(row.id))).map(row => String(row.bank_transaction_id)));
  for (const link of existingCheckLinks) {
    if (groupIds.has(String(link.reconciliation_id))) continue;
    const reconciliation = reconciliationById.get(String(link.reconciliation_id || ""));
    if (!reconciliation) continue;
    const transactionId = String(reconciliation.bank_transaction_id || "");
    const transaction = recoveredTransactionById.get(transactionId);
    const checkId = String(link.target_id || "");
    const check = checks.find((row) => String(row.id) === checkId);
    if (!transaction || !check) continue;
    await patchRows(rest, "accounting_bank_transactions", `id=eq.${transactionId}`, {
      reconciliation_status: "matched",
      updated_at: new Date().toISOString(),
    });
    await patchRows(rest, "accounting_checks", `id=eq.${checkId}`, {
      status: "collected",
      deposited_on: transaction.transaction_date,
      bank_evidence_status: "matched",
      notes: "Cobro Facto confirmado por depósito exacto en cartola BancoEstado.",
      metadata: {
        ...asObject(check.metadata),
        matched_bank_transaction_id: transactionId,
        matched_bank_transaction_date: transaction.transaction_date,
        bank_match_rule: "exact_amount+facto_date_window",
      },
      updated_at: new Date().toISOString(),
    });
    check.status = "collected";
    check.deposited_on = transaction.transaction_date;
    check.bank_evidence_status = "matched";
  }

  const bancoEstadoIds = new Set(bankAccounts
    .filter((row) => normalizeText(row.institution).includes("estado"))
    .map((row) => String(row.id)));
  const allBancoEstadoDeposits = (await selectAllRows(rest,
    `accounting_bank_transactions?select=*&entity_id=eq.${entityId}&amount_clp=gt.0&reconciliation_status=neq.ignored&order=transaction_date.asc`,
  )).filter((row) => {
    const description = normalizeText(row.description);
    return !groupedTransactions.has(String(row.id)) && bancoEstadoIds.has(String(row.bank_account_id)) &&
      description.includes("deposito") && description.includes("document");
  });

  // Facto can report several partial cheques for the same invoice with amounts
  // separated by one peso. Prefer the deposit closest to the cheque reception
  // date before the amount, otherwise two sequential cheques can be crossed.
  // This block repairs only reconciliations created by this cheque workflow;
  // reconciliations belonging to another target are never reassigned.
  const repairCandidates: Array<{ check: JsonRecord; deposit: JsonRecord; checkIndex: number; depositIndex: number; days: number; amountDelta: number }> = [];
  for (let checkIndex = 0; checkIndex < checks.length; checkIndex += 1) {
    const check = checks[checkIndex];
    if (asObject(check.metadata).deposit_group || asObject(check.metadata).legacy_reconciliation) continue;
    const receivedAmount = checkReceiptTotals.get(String(check.id)) || 0;
    if (receivedAmount < numeric(check.amount_clp) - 0.5) continue;
    for (let depositIndex = 0; depositIndex < allBancoEstadoDeposits.length; depositIndex += 1) {
      const deposit = allBancoEstadoDeposits[depositIndex];
      const amountDelta = Math.abs(numeric(check.amount_clp) - numeric(deposit.amount_clp));
      if (amountDelta > 1.005) continue;
      const receivedOn = String(check.received_on || "");
      const collectedOn = String(check.facto_collected_on || check.due_on || receivedOn);
      const depositOn = String(deposit.transaction_date || "");
      if (!dateWithinWindow(depositOn, receivedOn, collectedOn, 3, 21)) continue;
      repairCandidates.push({
        check,
        deposit,
        checkIndex,
        depositIndex,
        days: Math.abs(daysBetween(receivedOn, depositOn)),
        amountDelta,
      });
    }
  }
  const repairCheckCandidateCount = new Map<number, number>();
  const repairDepositCandidateCount = new Map<number, number>();
  for (const candidate of repairCandidates) {
    repairCheckCandidateCount.set(candidate.checkIndex, (repairCheckCandidateCount.get(candidate.checkIndex) || 0) + 1);
    repairDepositCandidateCount.set(candidate.depositIndex, (repairDepositCandidateCount.get(candidate.depositIndex) || 0) + 1);
  }
  repairCandidates.sort((left, right) =>
    (repairCheckCandidateCount.get(left.checkIndex) || 0) - (repairCheckCandidateCount.get(right.checkIndex) || 0)
    || (repairDepositCandidateCount.get(left.depositIndex) || 0) - (repairDepositCandidateCount.get(right.depositIndex) || 0)
    || left.days - right.days
    || left.amountDelta - right.amountDelta
    || String(left.check.id).localeCompare(String(right.check.id))
  );
  const desiredDepositByCheck = new Map<string, JsonRecord>();
  const desiredCheckByDeposit = new Map<string, JsonRecord>();
  for (const candidate of repairCandidates) {
    const checkId = String(candidate.check.id);
    const depositId = String(candidate.deposit.id);
    if (desiredDepositByCheck.has(checkId) || desiredCheckByDeposit.has(depositId)) continue;
    desiredDepositByCheck.set(checkId, candidate.deposit);
    desiredCheckByDeposit.set(depositId, candidate.check);
  }
  const confirmedCheckReconciliationByDeposit = new Map(existingCheckLinks
    .map((link) => allReconciliationById.get(String(link.reconciliation_id || "")))
    .filter((row) => row && String(row.status) === "confirmed")
    .map((row) => [String(row!.bank_transaction_id || ""), row!]));
  let bankEvidenceCorrections = 0;
  let bankEvidenceCorrectionClp = 0;
  for (const [depositId, desiredCheck] of desiredCheckByDeposit) {
    const reconciliation = confirmedCheckReconciliationByDeposit.get(depositId);
    if (!reconciliation) continue;
    const reconciliationId = String(reconciliation.id);
    const link = existingCheckLinks.find((row) => String(row.reconciliation_id || "") === reconciliationId);
    if (!link) continue;
    const currentCheckId = String(link.target_id || "");
    const desiredCheckId = String(desiredCheck.id);
    if (!currentCheckId || currentCheckId === desiredCheckId) continue;
    if (existingCheckLinks.some((row) => String(row.target_id || "") === desiredCheckId)) continue;
    const currentCheck = checks.find((row) => String(row.id) === currentCheckId);
    const currentDesiredDeposit = desiredDepositByCheck.get(currentCheckId);
    if (!currentCheck || !currentDesiredDeposit || String(currentDesiredDeposit.id) === depositId) continue;
    if (String(currentDesiredDeposit.reconciliation_status || "unmatched") !== "unmatched") continue;
    const deposit = allBancoEstadoDeposits.find((row) => String(row.id) === depositId);
    if (!deposit) continue;

    const oldEntry = (await selectRows(rest,
      `accounting_journal_entries?select=id,entry_date,status&entity_id=eq.${entityId}&idempotency_key=eq.${encodeURIComponent(`bank-reconciliation:${reconciliationId}`)}&limit=1`,
    ))[0];
    const correctedKey = `bank-reconciliation-corrected:${reconciliationId}`;
    const correctedEntry = (await selectRows(rest,
      `accounting_journal_entries?select=id&entity_id=eq.${entityId}&idempotency_key=eq.${encodeURIComponent(correctedKey)}&limit=1`,
    ))[0];
    if (!correctedEntry) {
      if (oldEntry && String(oldEntry.status) === "posted") {
        await rpc(rest, "accounting_reverse_journal_entry", {
          p_entry_id: oldEntry.id,
          p_reversal_date: oldEntry.entry_date,
          p_reason: "Corrección de asociación entre cheque Facto y depósito BancoEstado.",
        });
      }
      const depositAmount = numeric(deposit.amount_clp);
      const checkAmount = numeric(desiredCheck.amount_clp);
      const staged = (await selectRows(rest,
        `accounting_journal_entries?select=id&entity_id=eq.${entityId}&idempotency_key=eq.${encodeURIComponent(`bank-transaction:${depositId}`)}&status=in.(posted,reversed)&limit=1`,
      ))[0];
      await postAutomatedEntry(rest, profile, {
        entityId,
        periodId: periodForDate(periods, String(deposit.transaction_date)),
        date: String(deposit.transaction_date),
        description: `Cobro cheque ${String(desiredCheck.check_number)} corregido por cartola BancoEstado`,
        reference: String(deposit.operation_number || deposit.reference || depositId),
        sourceType: "SYSTEM",
        sourceDocumentId: null,
        idempotencyKey: correctedKey,
        currency: "CLP",
        exchangeRate: 1,
        lines: checkSettlementLines(
          accounts,
          bankLedgerById.get(String(deposit.bank_account_id || "")),
          Boolean(staged),
          depositAmount,
          checkAmount,
        ),
      });
    }
    await patchRows(rest, "accounting_reconciliation_links", `id=eq.${link.id}`, {
      target_id: desiredCheckId,
      target_reference: String(desiredCheck.source_business_key || desiredCheck.check_number),
      allocated_amount_clp: numeric(desiredCheck.amount_clp),
    });
    await patchRows(rest, "accounting_reconciliations", `id=eq.${reconciliationId}`, {
      matched_amount_clp: numeric(deposit.amount_clp),
      explanation: "Asociación corregida por monto con tolerancia de $1 y mayor proximidad a la fecha de recepción del cheque.",
      updated_at: new Date().toISOString(),
    });
    await patchRows(rest, "accounting_checks", `id=eq.${currentCheckId}`, {
      status: currentCheck.facto_collected_on ? "deposited" : "portfolio",
      deposited_on: null,
      bank_evidence_status: "pending",
      notes: currentCheck.facto_collected_on
        ? "Cobrado/inactivo en Facto; pendiente de confirmar el depósito correcto en cartola BancoEstado."
        : "Cheque informado por Facto; pendiente de cobro y cartola BancoEstado.",
      metadata: {
        ...asObject(currentCheck.metadata),
        matched_bank_transaction_id: null,
        matched_bank_transaction_date: null,
        bank_match_rule: null,
      },
      updated_at: new Date().toISOString(),
    });
    await patchRows(rest, "accounting_checks", `id=eq.${desiredCheckId}`, {
      status: "collected",
      deposited_on: deposit.transaction_date,
      bank_evidence_status: "matched",
      notes: "Cobro Facto confirmado por depósito en cartola BancoEstado con tolerancia documentada de $1.",
      metadata: {
        ...asObject(desiredCheck.metadata),
        matched_bank_transaction_id: depositId,
        matched_bank_transaction_date: deposit.transaction_date,
        bank_match_rule: "amount_tolerance_1_clp+closest_received_date",
      },
      updated_at: new Date().toISOString(),
    });
    link.target_id = desiredCheckId;
    currentCheck.status = currentCheck.facto_collected_on ? "deposited" : "portfolio";
    currentCheck.bank_evidence_status = "pending";
    desiredCheck.status = "collected";
    desiredCheck.bank_evidence_status = "matched";
    bankEvidenceCorrections += 1;
    bankEvidenceCorrectionClp += numeric(deposit.amount_clp);
  }

  // A retry can resume after the reconciliation link was reassigned but before
  // the previous cheque was reset. Rebuild the evidence flag from the durable
  // link set so a partially completed correction cannot leave two cheques
  // pointing at the same bank deposit.
  const linkedCheckIds = new Set(existingCheckLinks.map((row) => String(row.target_id || "")).filter(Boolean));
  for (const check of checks) {
    if (asObject(check.metadata).legacy_reconciliation) continue;
    if (String(check.bank_evidence_status || "pending") !== "matched") continue;
    if (linkedCheckIds.has(String(check.id))) continue;
    await patchRows(rest, "accounting_checks", `id=eq.${check.id}`, {
      status: check.facto_collected_on ? "deposited" : "portfolio",
      deposited_on: null,
      bank_evidence_status: "pending",
      notes: check.facto_collected_on
        ? "Cobrado/inactivo en Facto; pendiente de confirmar el depósito correcto en cartola BancoEstado."
        : "Cheque informado por Facto; pendiente de cobro y cartola BancoEstado.",
      metadata: {
        ...asObject(check.metadata),
        matched_bank_transaction_id: null,
        matched_bank_transaction_date: null,
        bank_match_rule: null,
      },
      updated_at: new Date().toISOString(),
    });
    check.status = check.facto_collected_on ? "deposited" : "portfolio";
    check.deposited_on = null;
    check.bank_evidence_status = "pending";
  }

  const bankTransactions = await selectAllRows(rest,
    `accounting_bank_transactions?select=*&entity_id=eq.${entityId}&amount_clp=gt.0&reconciliation_status=eq.unmatched&order=transaction_date.asc`,
  );
  const deposits = bankTransactions.filter((row) => {
    const description = normalizeText(row.description);
    return bancoEstadoIds.has(String(row.bank_account_id)) && description.includes("deposito") && description.includes("document");
  });
  const candidateRows: Array<{ check: JsonRecord; deposit: JsonRecord; checkIndex: number; depositIndex: number; days: number }> = [];
  for (let checkIndex = 0; checkIndex < checks.length; checkIndex += 1) {
    const check = checks[checkIndex];
    if (String(check.bank_evidence_status || "pending") === "matched" || asObject(check.metadata).legacy_reconciliation) continue;
    const receivedAmount = checkReceiptTotals.get(String(check.id)) || 0;
    if (receivedAmount < numeric(check.amount_clp) - 0.5) continue;
    for (let depositIndex = 0; depositIndex < deposits.length; depositIndex += 1) {
      const deposit = deposits[depositIndex];
      if (Math.abs(numeric(check.amount_clp) - numeric(deposit.amount_clp)) > 1.005) continue;
      const receivedOn = String(check.received_on || "");
      const collectedOn = String(check.facto_collected_on || check.due_on || receivedOn);
      const depositOn = String(deposit.transaction_date || "");
      if (!dateWithinWindow(depositOn, receivedOn, collectedOn, 3, 21)) continue;
      candidateRows.push({
        check,
        deposit,
        checkIndex,
        depositIndex,
        days: Math.abs(daysBetween(collectedOn, depositOn)),
      });
    }
  }
  const checkCandidateCount = new Map<number, number>();
  const depositCandidateCount = new Map<number, number>();
  for (const candidate of candidateRows) {
    checkCandidateCount.set(candidate.checkIndex, (checkCandidateCount.get(candidate.checkIndex) || 0) + 1);
    depositCandidateCount.set(candidate.depositIndex, (depositCandidateCount.get(candidate.depositIndex) || 0) + 1);
  }
  candidateRows.sort((left, right) =>
    (checkCandidateCount.get(left.checkIndex) || 0) - (checkCandidateCount.get(right.checkIndex) || 0)
    || (depositCandidateCount.get(left.depositIndex) || 0) - (depositCandidateCount.get(right.depositIndex) || 0)
    || left.days - right.days
    || String(left.check.id).localeCompare(String(right.check.id))
  );
  const usedChecks = new Set<string>();
  const usedDeposits = new Set<string>();
  let bankMatches = 0;
  let bankMatchedClp = 0;
  for (const candidate of candidateRows) {
    const checkId = String(candidate.check.id);
    const depositId = String(candidate.deposit.id);
    if (usedChecks.has(checkId) || usedDeposits.has(depositId)) continue;
    const amount = numeric(candidate.check.amount_clp);
    const depositAmount = numeric(candidate.deposit.amount_clp);
    const staged = (await selectRows(rest,
      `accounting_journal_entries?select=id&entity_id=eq.${entityId}&idempotency_key=eq.${encodeURIComponent(`bank-transaction:${depositId}`)}&status=in.(posted,reversed)&limit=1`,
    ))[0];
    const bankLedgerAccount = bankLedgerById.get(String(candidate.deposit.bank_account_id || ""));
    const lines = checkSettlementLines(accounts, bankLedgerAccount, Boolean(staged), depositAmount, amount);
    const previousLink = existingCheckLinks.find((row) => String(row.target_id || "") === checkId);
    let reconciliation = previousLink
      ? allReconciliationById.get(String(previousLink.reconciliation_id || ""))
      : null;
    if (!reconciliation) {
      reconciliation = (await insertRows(rest, "accounting_reconciliations", [{
        entity_id: entityId,
        bank_transaction_id: depositId,
        status: "proposed",
        confidence: "exact",
        score: 1,
        matched_amount_clp: depositAmount,
        explanation: "Cheque Facto conciliado por monto exacto o diferencia documentada de hasta $1 y ventana de fechas BancoEstado.",
      }]))[0];
      await insertRows(rest, "accounting_reconciliation_links", [{
        reconciliation_id: reconciliation.id,
        target_type: "check",
        target_id: checkId,
        target_reference: String(candidate.check.source_business_key || candidate.check.check_number),
        allocated_amount_clp: amount,
      }]);
      existingCheckLinks.push({ target_id: checkId, reconciliation_id: reconciliation.id });
      allReconciliationById.set(String(reconciliation.id), reconciliation);
    }
    await postAutomatedEntry(rest, profile, {
      entityId,
      periodId: periodForDate(periods, String(candidate.deposit.transaction_date)),
      date: String(candidate.deposit.transaction_date),
      description: `Cobro cheque ${String(candidate.check.check_number)} confirmado por cartola BancoEstado`,
      reference: String(candidate.deposit.operation_number || candidate.deposit.reference || depositId),
      sourceType: "SYSTEM",
      sourceDocumentId: null,
      idempotencyKey: `bank-reconciliation:${reconciliation.id}`,
      currency: "CLP",
      exchangeRate: 1,
      lines,
    });
    await patchRows(rest, "accounting_reconciliations", `id=eq.${reconciliation.id}`, {
      status: "confirmed",
      confidence: "exact",
      score: 1,
      matched_amount_clp: depositAmount,
      explanation: "Cheque Facto conciliado por monto exacto o diferencia documentada de hasta $1 y ventana de fechas BancoEstado.",
      confirmed_by: profile.id,
      confirmed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await patchRows(rest, "accounting_bank_transactions", `id=eq.${depositId}`, {
      reconciliation_status: "matched",
      updated_at: new Date().toISOString(),
    });
    await patchRows(rest, "accounting_checks", `id=eq.${checkId}`, {
      status: "collected",
      deposited_on: candidate.deposit.transaction_date,
      bank_evidence_status: "matched",
      notes: "Cobro Facto confirmado por depósito exacto en cartola BancoEstado.",
      metadata: {
        ...asObject(candidate.check.metadata),
        matched_bank_transaction_id: depositId,
        matched_bank_transaction_date: candidate.deposit.transaction_date,
        bank_match_rule: Math.abs(depositAmount - amount) <= 0.005
          ? "exact_amount+facto_date_window"
          : "amount_tolerance_1_clp+facto_date_window",
      },
      updated_at: new Date().toISOString(),
    });
    usedChecks.add(checkId);
    usedDeposits.add(depositId);
    bankMatches += 1;
    bankMatchedClp += depositAmount;
  }

  const refreshedChecks = await selectAllRows(rest, `accounting_checks?select=*&entity_id=eq.${entityId}&source_business_key=not.is.null`);
  const factoCollected = refreshedChecks.filter((row) => normalizeText(row.source_status).includes("inactivo") && row.facto_collected_on);
  const bankConfirmed = refreshedChecks.filter((row) => row.bank_evidence_status === "matched");
  const totalAmount = refreshedChecks.reduce((sum, row) => sum + numeric(row.amount_clp), 0);
  const factCollectedAmount = factoCollected.reduce((sum, row) => sum + numeric(row.amount_clp), 0);
  const bankConfirmedAmount = bankConfirmed.reduce((sum, row) => sum + numeric(row.amount_clp), 0);
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: "facto_checks.settled",
    entity_type: "accounting_check_batch",
    entity_id_text: String(batches[batches.length - 1].id),
    new_value: {
      physical_checks: refreshedChecks.length,
      total_amount_clp: totalAmount,
      facto_collected: factoCollected.length,
      facto_collected_amount_clp: factCollectedAmount,
      bank_confirmed: bankConfirmed.length,
      bank_confirmed_amount_clp: bankConfirmedAmount,
      bank_evidence_corrections: bankEvidenceCorrections,
      bank_evidence_correction_clp: bankEvidenceCorrectionClp,
      allocations_created: allocationsCreated,
      receivables_applied_clp: receivablesAppliedClp,
      warnings: allocationWarnings.slice(0, 50),
    },
  }]);
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return {
    physicalChecks: refreshedChecks.length,
    totalAmountClp: totalAmount,
    factoCollected: factoCollected.length,
    factoCollectedAmountClp: factCollectedAmount,
    factoCollectedPercent: refreshedChecks.length ? Math.round(factoCollected.length / refreshedChecks.length * 10000) / 100 : 0,
    bankConfirmed: bankConfirmed.length,
    bankConfirmedAmountClp: bankConfirmedAmount,
    bankConfirmedPercent: totalAmount ? Math.round(bankConfirmedAmount / totalAmount * 10000) / 100 : 0,
    bankMatchesCreated: bankMatches,
    bankMatchedClp,
    bankEvidenceCorrections,
    bankEvidenceCorrectionClp,
    allocationsCreated,
    receivablesAppliedClp,
    warnings: allocationWarnings,
  };
}

async function applyFactoCurrentState(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const requestedBatchId = payload.batchId ? requiredUuid(payload.batchId) : "";
  const batchPath = requestedBatchId
    ? `accounting_import_batches?select=*&id=eq.${requestedBatchId}&entity_id=eq.${entityId}&limit=1`
    : `accounting_import_batches?select=*&entity_id=eq.${entityId}&source_type=eq.COLLECTIONS&import_profile=eq.facto_unpaid_documents&status=eq.imported&order=created_at.desc&limit=1`;
  const batch = (await selectRows(rest, batchPath))[0];
  if (!batch) throw new HttpError(404, "No existe una foto importada de documentos impagos Facto.");
  if (asObject(batch.summary).source_format === verifiedUnpaidFormat) {
    throw new HttpError(409, "Este reporte verificado actualiza solo saldos informados. No autoriza ajustes al Libro Diario.");
  }
  if (String(batch.source_type) !== "COLLECTIONS" || String(batch.import_profile) !== "facto_unpaid_documents") {
    throw new HttpError(400, "El respaldo seleccionado no corresponde a documentos impagos Facto.");
  }

  if (asObject(batch.summary).preview_only === true
    || asObject(batch.summary).source_format === "facto_generic_documents_v1") {
    throw new HttpError(409, "Este listado general Facto es solo de previsualización. No se aplicará a cartera ni al Libro Diario.");
  }
  const importRows = await selectAllRows(rest, `accounting_import_rows?select=*&batch_id=eq.${batch.id}&status=neq.invalid&order=row_number.asc`);
  if (importRows.some((row) => asObject(row.normalized_data).source_format === "facto_generic_documents_v1")) {
    throw new HttpError(409, "El respaldo contiene un listado general Facto de solo previsualización. No se aplicará al Libro Diario.");
  }
  const createdOn = String(batch.created_at || "").slice(0, 10);
  const asOf = payload.asOf ? requiredDate(payload.asOf) : requiredDate(createdOn);
  const [sourceDocuments, receivables, payables, accountRows, periods] = await Promise.all([
    selectAllRows(rest, `accounting_source_documents?select=*&entity_id=eq.${entityId}&source_type=eq.FACTO`),
    selectAllRows(rest, `accounting_receivables?select=*&entity_id=eq.${entityId}`),
    selectAllRows(rest, `accounting_payables?select=*&entity_id=eq.${entityId}`),
    selectAllRows(rest, `accounting_accounts?select=id,classification&entity_id=eq.${entityId}&active=eq.true&allows_posting=eq.true`),
    selectAllRows(rest, `accounting_periods?select=*&entity_id=eq.${entityId}&status=neq.closed&order=starts_on.asc`),
  ]);
  if (!importRows.length) throw new HttpError(409, "La foto Facto no contiene filas válidas para aplicar.");

  const receivableBySource = new Map(receivables.map((row) => [String(row.source_document_id), row]));
  const payableBySource = new Map(payables.map((row) => [String(row.source_document_id), row]));
  const outstandingReceivableIds = new Set<string>();
  const outstandingPayableIds = new Set<string>();
  const representedSourceDocumentIds = new Set<string>();
  const now = new Date().toISOString();
  let linkedRows = 0;
  let unmatchedRows = 0;

  for (const importRow of importRows) {
    const data = asObject(importRow.normalized_data);
    const balanceKind = factoOpenBalanceKind(data);
    if (!balanceKind) continue;
    const direction = balanceKind === "receivable" ? "sale" : "purchase";
    let source = findFactoSourceDocument(sourceDocuments, data);
    let target = source
      ? direction === "sale" ? receivableBySource.get(String(source.id)) : payableBySource.get(String(source.id))
      : null;
    if (!target) {
      const created = await ensureFactoWorkbookDocument(rest, entityId, batch, importRow, data, source);
      source = created.source;
      target = created.target;
      sourceDocuments.push(source);
      if (direction === "sale") receivableBySource.set(String(source.id), target);
      else payableBySource.set(String(source.id), target);
    }
    if (!target || !source) {
      unmatchedRows += 1;
      continue;
    }

    const reportedPaid = Math.max(0, numeric(data.reported_paid_clp));
    const reportedBalance = Math.max(0, numeric(data.reported_balance_clp));
    const dueOn = String(target.due_on || "");
    const status = reportedBalance <= 1
      ? "paid"
      : reportedPaid > 0
      ? "partial"
      : dueOn && dueOn < asOf
      ? "overdue"
      : "pending";
    const table = direction === "sale" ? "accounting_receivables" : "accounting_payables";
    await patchRows(rest, table, `id=eq.${target.id}`, {
      reported_paid_amount_clp: reportedPaid,
      reported_balance_clp: reportedBalance,
      reported_at: now,
      reported_source_batch_id: batch.id,
      status,
      updated_at: now,
    });
    if (direction === "sale") outstandingReceivableIds.add(String(target.id));
    else outstandingPayableIds.add(String(target.id));
    representedSourceDocumentIds.add(String(source.id));
    linkedRows += 1;
  }

  const snapshotResult = await rpc(rest, "accounting_apply_facto_outstanding_snapshot", {
    p_entity_id: entityId,
    p_batch_id: batch.id,
    p_as_of: asOf,
    p_receivable_ids: [...outstandingReceivableIds],
    p_payable_ids: [...outstandingPayableIds],
  });
  const [refreshedReceivables, refreshedPayables, trialRows] = await Promise.all([
    selectAllRows(rest, `accounting_receivables?select=source_document_id,reported_balance_clp,balance_clp&entity_id=eq.${entityId}`),
    selectAllRows(rest, `accounting_payables?select=source_document_id,reported_balance_clp,balance_clp&entity_id=eq.${entityId}`),
    rpc(rest, "accounting_trial_balance", { p_entity_id: entityId, p_from: "1900-01-01", p_to: asOf }),
  ]);
  const targetReceivablesClp = refreshedReceivables.reduce(
    (sum, row) => sum + numeric(row.reported_balance_clp ?? row.balance_clp),
    0,
  );
  const targetPayablesClp = refreshedPayables.reduce(
    (sum, row) => sum + numeric(row.reported_balance_clp ?? row.balance_clp),
    0,
  );
  const accounts = new Map(accountRows.map((row) => [String(row.classification), String(row.id)]));
  const receivablesAccountId = postingAccount(accounts, "receivables");
  const payablesAccountId = postingAccount(accounts, "payables");
  const trial = Array.isArray(trialRows) ? trialRows.map(asObject) : [];
  const receivablesTrial = trial.find((row) => String(row.account_id) === receivablesAccountId);
  const payablesTrial = trial.find((row) => String(row.account_id) === payablesAccountId);
  const currentReceivablesClp = numeric(receivablesTrial?.debits) - numeric(receivablesTrial?.credits);
  const currentPayablesClp = numeric(payablesTrial?.credits) - numeric(payablesTrial?.debits);
  const adjustment = buildFactoCurrentStateAdjustment({
    currentReceivablesClp,
    targetReceivablesClp,
    currentPayablesClp,
    targetPayablesClp,
  });
  let journalEntry: JsonRecord | null = null;
  if (adjustment.lines.length) {
    const moneyKey = (value: number) => Math.round(value * 100) / 100;
    journalEntry = await postAutomatedEntry(rest, profile, {
      entityId,
      periodId: periodForDate(periods, asOf),
      date: asOf,
      description: `Alineación de saldos actuales con foto de impagos Facto al ${asOf}`,
      reference: String(batch.file_name || batch.id),
      sourceType: "FACTO",
      sourceDocumentId: null,
      idempotencyKey: `facto-current-state:${batch.id}:${asOf}:ar-${moneyKey(currentReceivablesClp)}-${moneyKey(targetReceivablesClp)}:ap-${moneyKey(currentPayablesClp)}-${moneyKey(targetPayablesClp)}`,
      currency: "CLP",
      exchangeRate: 1,
      lines: adjustment.lines.map((line) => postingLine(
        accounts,
        line.classification,
        line.debit,
        line.credit,
        line.description,
      )),
    });
  }

  // La foto vigente queda representada por el asiento agregado de alineacion.
  // Solo cambia el estado documental despues de que el asiento termino bien;
  // no crea pagos ni evidencia bancaria.
  const accountedSourceDocumentIds = new Set([
    ...representedSourceDocumentIds,
    ...refreshedReceivables.map((row) => String(row.source_document_id || "")).filter(Boolean),
    ...refreshedPayables.map((row) => String(row.source_document_id || "")).filter(Boolean),
  ]);
  await Promise.all([...accountedSourceDocumentIds].map((sourceDocumentId) =>
    patchRows(rest, "accounting_source_documents", `id=eq.${sourceDocumentId}`, {
      status: "posted",
      updated_at: now,
    })
  ));

  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: "facto_outstanding_snapshot.applied",
    entity_type: "accounting_import_batch",
    entity_id_text: String(batch.id),
    new_value: {
      as_of: asOf,
      linked_rows: linkedRows,
      unmatched_rows: unmatchedRows,
      outstanding_receivables: outstandingReceivableIds.size,
      outstanding_payables: outstandingPayableIds.size,
      current_receivables_clp: currentReceivablesClp,
      target_receivables_clp: targetReceivablesClp,
      current_payables_clp: currentPayablesClp,
      target_payables_clp: targetPayablesClp,
      receivables_delta_clp: adjustment.receivablesDelta,
      payables_delta_clp: adjustment.payablesDelta,
      journal_entry_id: journalEntry?.id || null,
      snapshot_result: snapshotResult,
      bank_evidence_created: false,
    },
  }]);
  await rpc(rest, "accounting_refresh_controls", { p_entity_id: entityId });
  return {
    batchId: batch.id,
    asOf,
    linkedRows,
    unmatchedRows,
    outstandingReceivables: outstandingReceivableIds.size,
    outstandingPayables: outstandingPayableIds.size,
    currentReceivablesClp,
    targetReceivablesClp,
    currentPayablesClp,
    targetPayablesClp,
    receivablesDeltaClp: adjustment.receivablesDelta,
    payablesDeltaClp: adjustment.payablesDelta,
    journalEntryId: journalEntry?.id || null,
    snapshot: snapshotResult,
    bankEvidenceCreated: false,
  };
}

function daysBetween(left: string, right: string) {
  const leftTime = Date.parse(`${left}T00:00:00Z`);
  const rightTime = Date.parse(`${right}T00:00:00Z`);
  if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) return Number.MAX_SAFE_INTEGER;
  return Math.round((leftTime - rightTime) / 86400000);
}

function dateWithinWindow(value: string, start: string, end: string, daysBefore: number, daysAfter: number) {
  const valueTime = Date.parse(`${value}T00:00:00Z`);
  const startTime = Date.parse(`${start}T00:00:00Z`) - daysBefore * 86400000;
  const endTime = Date.parse(`${end}T00:00:00Z`) + daysAfter * 86400000;
  return Number.isFinite(valueTime) && Number.isFinite(startTime) && Number.isFinite(endTime)
    && valueTime >= startTime && valueTime <= endTime;
}

async function createCheck(rest: RestClient, profile: Profile, payload: JsonRecord) {
  const entityId = requiredUuid(payload.entityId);
  const receivableId = optionalText(payload.receivableId, 80);
  const row = (await insertRows(rest, "accounting_checks", [{
    entity_id: entityId,
    receivable_id: receivableId ? requiredUuid(receivableId) : null,
    customer_name: requiredText(payload.customerName, 180),
    bank_name: requiredText(payload.bankName, 120),
    check_number: requiredText(payload.checkNumber, 80),
    amount_clp: positiveNumber(payload.amountClp),
    received_on: requiredDate(payload.receivedOn),
    due_on: payload.dueOn ? requiredDate(payload.dueOn) : null,
    status: "portfolio",
    notes: optionalText(payload.notes, 800) || null,
  }]))[0];
  if (!row) throw new HttpError(500, "No se pudo registrar el cheque.");
  await insertRows(rest, "accounting_audit_events", [{
    entity_id: entityId,
    actor_id: profile.id,
    action: "check.created",
    entity_type: "accounting_check",
    entity_id_text: String(row.id),
    new_value: {
      customer_name: row.customer_name,
      bank_name: row.bank_name,
      check_number: row.check_number,
      amount_clp: row.amount_clp,
      status: row.status,
    },
  }]);
  return { id: row.id };
}

async function report(rest: RestClient, url: URL) {
  const entityId = requiredUuid(url.searchParams.get("entityId"));
  const from = requiredDate(url.searchParams.get("from"));
  const to = requiredDate(url.searchParams.get("to"));
  const kind = url.searchParams.get("kind") || "balance8";
  if (kind === "balance8") {
    const rows = await rpc(rest, "accounting_balance_eight_columns", { p_entity_id: entityId, p_from: from, p_to: to }) as unknown[];
    const amountKeys = ["debits", "credits", "debit_balance", "credit_balance", "assets", "liabilities", "losses", "gains"];
    const totals = Object.fromEntries(amountKeys.map((key) => [
      key,
      rows.reduce<number>((sum, row) => sum + numericValue(asObject(row)[key]), 0),
    ]));
    const debitCreditDifference = numeric(totals.debits) - numeric(totals.credits);
    const balanceDifference = numeric(totals.debit_balance) - numeric(totals.credit_balance);
    const presentationDifference = numeric(totals.assets) + numeric(totals.losses) - numeric(totals.liabilities) - numeric(totals.gains);
    const netResult = numeric(totals.gains) - numeric(totals.losses);
    const [bankAccounts, bankTransactions, snapshots] = await Promise.all([
      selectAllRows(rest, `accounting_bank_accounts?select=*&entity_id=eq.${entityId}&active=eq.true&order=institution.asc`),
      selectAllRows(rest, `accounting_bank_transactions?select=*&entity_id=eq.${entityId}&reconciliation_status=neq.ignored&order=transaction_date.desc,created_at.desc`),
      selectAllRows(rest, `accounting_bank_balance_snapshots?select=*&entity_id=eq.${entityId}&status=eq.verified&order=as_of_date.desc,created_at.desc`),
    ]);
    const bankReality = await buildBankReality(rest, entityId, bankAccounts, bankTransactions, snapshots);
    return {
      kind,
      rows: [
        ...rows,
        { code: "TOTAL", account_name: "Totales", ...totals },
      ],
      summary: {
        totals,
        losses: numeric(totals.losses),
        gains: numeric(totals.gains),
        netResult,
        resultType: netResult > 0.005 ? "profit" : netResult < -0.005 ? "loss" : "balanced",
        debitCreditDifference,
        balanceDifference,
        presentationDifference,
        balanced: Math.abs(debitCreditDifference) < 0.5 && Math.abs(balanceDifference) < 0.5 && Math.abs(presentationDifference) < 0.5,
        bankReality,
      },
    };
  }
  if (kind === "trial") return { kind, rows: await rpc(rest, "accounting_trial_balance", { p_entity_id: entityId, p_from: from, p_to: to }) };
  if (kind === "income") return { kind, rows: await rpc(rest, "accounting_income_statement", { p_entity_id: entityId, p_from: from, p_to: to }) };
  if (kind === "cashflow") return { kind, rows: await rpc(rest, "accounting_cash_flow", { p_entity_id: entityId, p_from: from, p_to: to }) };
  if (kind === "journal") {
    const entries = await selectRows(rest, `accounting_journal_entries?select=id,entry_date,entry_number,description,reference,source_type,accounting_journal_lines(account_id,line_number,debit_clp,credit_clp,currency,description)&entity_id=eq.${entityId}&status=in.(posted,reversed)&entry_date=gte.${from}&entry_date=lte.${to}&order=entry_date.asc,entry_number.asc&limit=5000`);
    const accountIds = [...new Set(entries.flatMap((entry) => {
      const lines = Array.isArray(entry.accounting_journal_lines) ? entry.accounting_journal_lines : [];
      return lines.map((line) => String(asObject(line).account_id || "")).filter(Boolean);
    }))];
    const accounts = accountIds.length
      ? await selectRows(rest, `accounting_accounts?select=id,code,name&id=in.(${accountIds.join(",")})`)
      : [];
    const accountMap = new Map(accounts.map((account) => [String(account.id), account]));
    const rows = entries.flatMap((entry) => {
      const lines = Array.isArray(entry.accounting_journal_lines) ? entry.accounting_journal_lines : [];
      return lines
        .map((rawLine) => asObject(rawLine))
        .sort((a, b) => numeric(a.line_number) - numeric(b.line_number))
        .map((line) => {
          const account = accountMap.get(String(line.account_id)) || {};
          return {
            fecha: entry.entry_date,
            comprobante: entry.entry_number,
            cuenta_codigo: account.code || "",
            cuenta: account.name || "Cuenta sin identificar",
            glosa: line.description || entry.description,
            referencia: entry.reference || "",
            origen: entry.source_type,
            moneda: line.currency || "CLP",
            debe_clp: numeric(line.debit_clp),
            haber_clp: numeric(line.credit_clp),
          };
        });
    });
    return { kind, rows };
  }
  if (kind === "ledger") {
    const accountId = requiredUuid(url.searchParams.get("accountId"));
    const account = (await selectRows(rest, `accounting_accounts?select=id,code,name,normal_balance&entity_id=eq.${entityId}&id=eq.${accountId}&limit=1`))[0];
    if (!account) throw new HttpError(404, "La cuenta solicitada no existe en esta empresa.");
    const rawRows = await selectRows(rest, `accounting_journal_lines?select=line_number,debit_clp,credit_clp,currency,description,metadata,accounting_journal_entries!inner(entry_date,entry_number,description,reference,source_type,source_module,source_document_id,idempotency_key,status)&account_id=eq.${accountId}&accounting_journal_entries.entry_date=gte.${from}&accounting_journal_entries.entry_date=lte.${to}&accounting_journal_entries.status=in.(posted,reversed)&limit=5000`);
    rawRows.sort((left, right) => {
      const leftEntry = asObject(left.accounting_journal_entries);
      const rightEntry = asObject(right.accounting_journal_entries);
      return String(leftEntry.entry_date || "").localeCompare(String(rightEntry.entry_date || ""))
        || numeric(leftEntry.entry_number) - numeric(rightEntry.entry_number)
        || numeric(left.line_number) - numeric(right.line_number);
    });
    const transactionIds = [...new Set(rawRows.map((line) => accountingLineBankTransactionId(line)).filter(Boolean))];
    const sourceDocumentIds = [...new Set(rawRows.map((line) => String(asObject(line.accounting_journal_entries).source_document_id || "")).filter(Boolean))];
    const [transactions, sourceDocuments] = await Promise.all([
      transactionIds.length
        ? selectAllRows(rest, `accounting_bank_transactions?select=id,transaction_date,description,reference,operation_number,import_batch_id,metadata,accounting_bank_accounts(institution,account_name),accounting_import_batches(file_name)&id=in.(${transactionIds.join(",")})`)
        : Promise.resolve([]),
      sourceDocumentIds.length
        ? selectAllRows(rest, `accounting_source_documents?select=id,folio,counterpart_name,counterpart_tax_id,source_type&id=in.(${sourceDocumentIds.join(",")})`)
        : Promise.resolve([]),
    ]);
    const transactionMap = new Map(transactions.map((transaction) => [String(transaction.id), transaction]));
    const sourceDocumentMap = new Map(sourceDocuments.map((document) => [String(document.id), document]));
    let runningBalance = 0;
    const creditNature = account.normal_balance === "credit";
    const rows = rawRows.map((line) => {
      const entry = asObject(line.accounting_journal_entries);
      const debit = numeric(line.debit_clp);
      const credit = numeric(line.credit_clp);
      const transaction = transactionMap.get(accountingLineBankTransactionId(line)) || null;
      const transactionMetadata = asObject(transaction?.metadata);
      const bankAccount = asObject(transaction?.accounting_bank_accounts);
      const importBatch = asObject(transaction?.accounting_import_batches);
      const sourceDocument = sourceDocumentMap.get(String(entry.source_document_id || "")) || null;
      const employee = identifyPayrollEmployee(transaction?.description || entry.description);
      runningBalance += creditNature ? credit - debit : debit - credit;
      return {
        fecha: entry.entry_date,
        comprobante: entry.entry_number,
        cuenta_codigo: account.code,
        cuenta: account.name,
        glosa_asiento: entry.description,
        detalle: line.description || entry.description,
        contraparte: employee?.name || transactionMetadata.employee_name || sourceDocument?.counterpart_name || "—",
        rut: employee?.taxId || transactionMetadata.employee_tax_id || sourceDocument?.counterpart_tax_id || "—",
        banco: bankAccount.institution || "—",
        numero_operacion: transaction?.operation_number || transaction?.reference || entry.reference || "—",
        archivo_origen: importBatch.file_name || (sourceDocument ? sourceDocument.source_type : "—"),
        referencia: entry.reference || "",
        origen: entry.source_module || entry.source_type || "—",
        debe_clp: debit,
        haber_clp: credit,
        saldo_acumulado_clp: runningBalance,
      };
    });
    return { kind, rows };
  }
  throw new HttpError(400, "Informe no soportado.");
}

function accountingLineBankTransactionId(line: JsonRecord) {
  const metadata = asObject(line.metadata);
  const explicit = String(metadata.bank_transaction_id || "");
  if (/^[0-9a-f-]{36}$/i.test(explicit)) return explicit;
  const entry = asObject(line.accounting_journal_entries);
  const match = String(entry.idempotency_key || "").match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return match?.[1] || "";
}


function findFactoSourceDocument(documents: JsonRecord[], data: JsonRecord) {
  if (data.source_format === verifiedUnpaidFormat) {
    if (data.accounting_review_required === "totals_mismatch" && data.verified_source_key) {
      const matches = documents.filter(row => row.source_key === data.verified_source_key);
      if (matches.length > 1) throw new HttpError(409, "La compra tiene mas de una identidad contable. Revisa el reporte.");
      return matches[0] || null;
    }
    const source = documents.find(row => row.id === data.verified_source_document_id);
    if (!source) throw new HttpError(409, "El documento verificado ya no esta disponible. Revisa nuevamente el reporte.");
    return source;
  }
  const folio = normalizeDocumentNumber(data.document_number || data.source_document_number);
  if (!folio) return null;
  const documentType = String(data.document_type || "");
  const direction = String(data.direction || "");
  const prefix = direction === "sale" || direction === "receipt" ? "sales_" : direction === "purchase" || direction === "payment" ? "purchase_" : "";
  const taxId = normalizeTaxForMatch(data.counterpart_tax_id || data.customer_tax_id);
  const name = normalizeText(data.counterpart_name || data.customer_name || "");
  const candidates = documents
    .filter((row) => normalizeDocumentNumber(row.folio) === folio)
    .filter((row) => {
      const rowType = String(row.document_type || "");
      if (prefix && !rowType.startsWith(prefix)) return false;
      const foreignInvoice = normalizeText(data.document_type_label || "").includes("extranjera")
        && ["purchase_document", "purchase_invoice"].includes(documentType)
        && ["purchase_document", "purchase_invoice"].includes(rowType);
      if (documentType && rowType !== documentType && !foreignInvoice) return false;
      const rowTaxId = normalizeTaxForMatch(row.counterpart_tax_id);
      if (taxId && rowTaxId) return taxId === rowTaxId;
      if (taxId || name) return Boolean(name && normalizeText(row.counterpart_name) === name);
      return true;
    });
  if (candidates.length > 1) throw new HttpError(409, `Hay más de un documento Facto compatible con el folio ${folio}. Revisa su RUT y tipo antes de importar.`);
  return candidates[0] || null;
}

function factoOpenBalanceKind(data: JsonRecord): "receivable" | "payable" | null {
  if (isFactoDispatchGuide(data.document_type, data.document_type_label)) return null;
  const declared = String(data.balance_kind || "");
  if (declared === "receivable" || declared === "payable") return declared;
  if (declared === "adjustment" || declared === "informational") return null;
  const documentType = String(data.document_type || "").toLowerCase();
  if (documentType.endsWith("_credit_note") || documentType.endsWith("_receipt") || documentType.endsWith("_exempt_receipt")) return null;
  const direction = String(data.direction || "");
  if (direction === "sale") return "receivable";
  if (direction === "purchase") return "payable";
  return null;
}

async function ensureFactoWorkbookDocument(
  rest: RestClient,
  entityId: string,
  batch: JsonRecord,
  importRow: JsonRecord,
  data: JsonRecord,
  existingSource: JsonRecord | null = null,
  reportedPurchase?: JsonRecord,
) {
  if (isFactoDispatchGuide(data.document_type, data.document_type_label)) {
    throw new HttpError(409, "Una guía de despacho no genera cuentas por cobrar ni por pagar; utiliza la factura relacionada.");
  }
  const direction = String(data.direction || "");
  const documentType = String(data.document_type || "");
  const documentNumber = String(data.document_number || "").trim();
  const totalClp = Math.max(0, numeric(data.total_clp));
  const issuedOn = String(data.issued_on || "");
  if (!documentNumber || !issuedOn || totalClp <= 0 || !["sale", "purchase"].includes(direction)) {
    throw new Error("El documento Facto complementario no contiene los datos mínimos para crear su respaldo contable.");
  }
  const fingerprint = await sha256Text([direction, documentType, normalizeDocumentNumber(documentNumber), normalizeTaxForMatch(data.counterpart_tax_id) || normalizeText(data.counterpart_name)].join("|"));
  const sourceKey = `facto-workbook:${direction}:${fingerprint}`;
  const now = new Date().toISOString();
  let source = existingSource;
  if (data.accounting_review_required) {
    if (data.accounting_review_required !== "totals_mismatch" || !reportedPurchase
      || reportedPurchase.source_key !== data.verified_source_key || reportedPurchase.source_id !== data.verified_integration_record_id) {
      throw new HttpError(409, "Falta evidencia vigente para conservar el saldo de la compra observada.");
    }
    if (!source) {
      // Insert only: a concurrent sync wins the unique key; never overwrite its
      // validation/posting state or replace taxes with workbook aggregates.
      const { id: _evidenceId, ...evidence } = reportedPurchase;
      void _evidenceId;
      source = (await insertRows(rest, "accounting_source_documents", [{ ...evidence, entity_id: entityId, updated_at: now }]))[0];
    }
  }
  source ||= (await upsertRowsSelected(rest, "accounting_source_documents", [{
    entity_id: entityId,
    source_type: "FACTO",
    source_id: String(importRow.id || ""),
    source_key: sourceKey,
    document_type: documentType || `${direction === "sale" ? "sales" : "purchase"}_invoice`,
    external_id: `workbook:${fingerprint}`,
    folio: documentNumber,
    counterpart_tax_id: data.counterpart_tax_id || null,
    counterpart_name: data.counterpart_name || "Contraparte informada por Facto",
    issued_on: issuedOn,
    due_on: null,
    currency: "CLP",
    exchange_rate: 1,
    net_amount: Math.max(0, numeric(data.net_clp)),
    tax_amount: Math.max(0, numeric(data.tax_clp)),
    exempt_amount: Math.max(0, numeric(data.exempt_clp)),
    total_amount: totalClp,
    total_clp: totalClp,
    status: "validated",
    data_quality: "validated",
    raw_payload: {
      evidence: "Facto Excel complementario",
      import_batch_id: batch.id,
      import_row_id: importRow.id,
      file_name: batch.file_name,
      normalized_data: data,
    },
    observed_at: now,
    updated_at: now,
  }], "entity_id,source_type,source_key", "*"))[0];
  if (!source) throw new Error("No se pudo conservar el documento complementario de Facto.");

  const common = {
    entity_id: entityId,
    source_document_id: source.id,
    document_number: documentNumber,
    issued_on: issuedOn,
    due_on: null,
    currency: "CLP",
    exchange_rate: 1,
    original_amount: totalClp,
    original_amount_clp: totalClp,
    paid_amount_clp: 0,
    status: "pending",
    notes: `Creado desde respaldo Facto ${String(batch.file_name || "Excel")}; requiere conciliación bancaria.${data.accounting_review_required ? " Saldo contrastado; desglose contable pendiente de revision." : ""}`,
    updated_at: now,
  };
  const table = direction === "sale" ? "accounting_receivables" : "accounting_payables";
  const counterpart = direction === "sale"
    ? { customer_tax_id: data.counterpart_tax_id || null, customer_name: data.counterpart_name || "Cliente informado por Facto" }
    : { supplier_tax_id: data.counterpart_tax_id || null, supplier_name: data.counterpart_name || "Proveedor informado por Facto" };
  const current = data.source_format === verifiedUnpaidFormat
    ? (await selectRows(rest, `${table}?select=*&entity_id=eq.${entityId}&source_document_id=eq.${source.id}&limit=1`))[0] : null;
  const target = current || (data.source_format === verifiedUnpaidFormat
    ? (await insertRows(rest, table, [{ ...common, ...counterpart }]))[0]
    : (await upsertRowsSelected(rest, table, [{ ...common, ...counterpart }], "entity_id,source_document_id", "*"))[0]);
  if (!target) throw new Error("No se pudo crear la cuenta corriente del documento complementario de Facto.");
  return { source, target };
}

async function existingFactoExcelDuplicates(
  rest: RestClient,
  entityId: string,
  preview: FactoExcelPreview,
) {
  const duplicateFingerprints = new Set<string>();
  if (preview.source_type === "PAYMENTS") {
    const existing = await selectAllRows(rest,
      `accounting_payment_events?select=fingerprint&entity_id=eq.${entityId}`,
    );
    const fingerprints = new Set(existing.map((row) => String(row.fingerprint)));
    for (const row of preview.rows) {
      if (fingerprints.has(row.fingerprint)) duplicateFingerprints.add(row.fingerprint);
    }
  }
  // Cheques are snapshots to upsert, not immutable payment events to skip.
  return duplicateFingerprints;
}

function findExistingFactoCheck(checks: JsonRecord[], data: JsonRecord): JsonRecord | undefined {
  const key = physicalCheckBusinessKey(data);
  const exact = checks.filter((row) => row.source_business_key === key);
  if (exact.length > 1) throw new HttpError(409, `Hay más de un cheque ${data.check_number} con la misma identidad. Revisa la cartera.`);
  if (exact[0]) return exact[0];
  const taxId = normalizeTaxForMatch(data.customer_tax_id);
  const matches = checks.filter((row) => {
    if (checkBusinessKey(row.bank_name, row.check_number) !== checkBusinessKey(data.issuer_bank, data.check_number)) return false;
    if (dateValue(row.received_on) !== dateValue(data.received_on)) return false;
    const metadata = asObject(row.metadata);
    const existingTaxId = normalizeTaxForMatch(metadata.customer_tax_id);
    return taxId && existingTaxId ? taxId === existingTaxId : normalizeText(row.customer_name) === normalizeText(data.customer_name);
  });
  if (matches.length > 1) throw new HttpError(409, `No se puede identificar de forma única el cheque ${data.check_number}. Revisa sus fechas y titular.`);
  return matches[0];
}

function checkBusinessKey(bankName: unknown, checkNumber: unknown) {
  return `${normalizeText(bankName)}|${normalizeDocumentNumber(checkNumber)}`;
}

function physicalCheckBusinessKey(data: JsonRecord) {
  const bank = normalizeText(data.issuer_bank || data.bank_name);
  const number = normalizeDocumentNumber(data.check_number);
  const receivedOn = dateValue(data.received_on);
  const collectedOn = dateValue(data.due_on || data.facto_collected_on);
  const customerTaxId = normalizeTaxForMatch(data.customer_tax_id);
  if (!bank || !number || !receivedOn) return "";
  return [bank, number, receivedOn, collectedOn || "pending", customerTaxId || normalizeText(data.customer_name) || "unknown"].join("|");
}

function normalizeDocumentNumber(value: unknown) {
  return String(value ?? "").trim().replace(/\.0+$/, "").replace(/[^a-z0-9-]/gi, "").toUpperCase();
}

function normalizeTaxForMatch(value: unknown) {
  return String(value ?? "").toUpperCase().replace(/[^0-9K]/g, "");
}

async function expectedBankAccount(rest: RestClient, entityId: string, institution: string) {
  const normalized = normalizeText(institution);
  const canonical = normalized.includes("mercado")
    ? "Mercado Pago"
    : normalized.includes("estado")
    ? "BancoEstado"
    : normalized.includes("scotia")
    ? "Scotiabank"
    : institution;
  const existing = await selectRows(rest,
    `accounting_bank_accounts?select=*&entity_id=eq.${entityId}&institution=eq.${encodeURIComponent(canonical)}&currency=eq.CLP&active=eq.true&order=created_at.asc&limit=1`,
  );
  if (existing[0]) return existing[0];
  const source = canonical === "BancoEstado" ? "BANCO_ESTADO" : canonical === "Mercado Pago" ? "MERCADO_PAGO" : "SCOTIABANK";
  return await bankAccountForBatch(rest, entityId, source, "Pendiente cartola Facto", "CLP");
}

async function ensureBankAccount(rest: RestClient, entityId: string, preview: { profile: string; currency: string; account_hint: string; requires_existing_account?: boolean }) {
  const source = sourceType(preview.profile);
  return await bankAccountForBatch(rest, entityId, source, preview.account_hint, preview.currency, {
    requireExisting: preview.requires_existing_account === true,
  });
}

async function bankAccountForBatch(rest: RestClient, entityId: string, source: string, accountHint: string, currency: string, options: { requireExisting?: boolean; expectedId?: string } = {}) {
  const institution = source === "BANCO_ESTADO" ? "BancoEstado" : source === "MERCADO_PAGO" ? "Mercado Pago" : "Scotiabank";
  const rows = await selectRows(rest, `accounting_bank_accounts?select=*&entity_id=eq.${entityId}&institution=eq.${encodeURIComponent(institution)}&account_number_masked=eq.${encodeURIComponent(accountHint)}&currency=eq.${currency}&active=eq.true&limit=${options.requireExisting ? 2 : 1}`);
  if (options.requireExisting) {
    if (source !== "SCOTIABANK" || !/^[0-9]{5,15}$/.test(accountHint) || !["CLP", "USD"].includes(currency)
      || rows.length !== 1 || (options.expectedId && String(rows[0].id) !== options.expectedId)) {
      throw new HttpError(409, "Número Línea requiere una cuenta Scotiabank existente, activa y exacta. No se creó ni modificó ninguna cuenta.");
    }
    return rows[0];
  }
  if (rows[0]) return rows[0];
  const accountCode = source === "BANCO_ESTADO"
    ? "1.1.03"
    : source === "MERCADO_PAGO"
    ? "1.1.04"
    : currency === "USD"
    ? "1.1.05"
    : "1.1.02";
  const account = (await selectRows(rest,
    `accounting_accounts?select=id&entity_id=eq.${entityId}&code=eq.${accountCode}&allows_posting=eq.true&limit=1`,
  ))[0];
  if (!account) throw new HttpError(409, `Falta una cuenta contable para ${institution} ${currency}.`);
  const compatible = await selectAllRows(rest,
    `accounting_bank_accounts?select=*&entity_id=eq.${entityId}&institution=eq.${encodeURIComponent(institution)}&currency=eq.${currency}&ledger_account_id=eq.${account.id}&active=eq.true&order=created_at.asc`,
  );
  if (compatible.length === 1 && isGenericBankAccountHint(compatible[0].account_number_masked, institution, currency)) {
    const updated = await patchRows(rest, "accounting_bank_accounts", `id=eq.${compatible[0].id}`, {
      account_number_masked: accountHint,
      account_name: `${institution} ${currency}`,
      updated_at: new Date().toISOString(),
    });
    if (updated[0]) return updated[0];
  }
  return (await insertRows(rest, "accounting_bank_accounts", [{
    entity_id: entityId, institution, account_name: `${institution} ${currency}`,
    account_number_masked: accountHint, currency, ledger_account_id: account.id,
  }]))[0];
}

function isGenericBankAccountHint(value: unknown, institution: string, currency: string) {
  const normalized = normalizeText(value);
  return !normalized
    || normalized.includes("pendiente cartola")
    || normalized === normalizeText(`${institution} ${currency}`)
    || normalized === normalizeText(institution);
}

async function downloadStorage(rest: RestClient, path: string) {
  const clean = path.replace(/^\/+/, "");
  const response = await fetch(`${rest.url}/storage/v1/object/accounting-evidence/${clean}`, { headers: serviceHeaders(rest) });
  if (!response.ok) throw new HttpError(response.status, `No se pudo leer el archivo importado: ${(await response.text()).slice(0, 200)}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function authenticate(request: Request, rest: RestClient) {
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "Debes iniciar sesión.");
  const response = await fetch(`${rest.url}/auth/v1/user`, { headers: { apikey: rest.anonKey, Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new HttpError(401, "Sesión inválida o expirada.");
  const user = await response.json() as JsonRecord;
  return { id: String(user.id || "") };
}

async function getProfile(rest: RestClient, userId: string): Promise<Profile | null> {
  const row = (await selectRows(rest, `profiles?select=id,full_name,role,active&id=eq.${userId}&limit=1`))[0];
  if (!row) return null;
  const role = String(row.role || "visualizador") as AppRole;
  return { id: String(row.id), full_name: String(row.full_name || ""), role: role in rolePermissions ? role : "visualizador", active: row.active !== false };
}

function requirePermission(profile: Profile, permission: string) {
  if (!rolePermissions[profile.role].has(permission)) throw new HttpError(403, "No tienes permiso para esta operación financiera.");
}

async function selectRows(rest: RestClient, path: string): Promise<JsonRecord[]> {
  const response = await restFetch(rest, `${rest.url}/rest/v1/${path}`, { headers: serviceHeaders(rest) });
  if (!response.ok) throw new HttpError(response.status, `Error leyendo contabilidad: ${(await response.text()).slice(0, 400)}`);
  return await response.json() as JsonRecord[];
}

async function selectAllRows(rest: RestClient, path: string, pageSize = 1000): Promise<JsonRecord[]> {
  const rows: JsonRecord[] = [];
  const separator = path.includes("?") ? "&" : "?";
  for (let offset = 0; offset < 50000; offset += pageSize) {
    const page = await selectRows(rest, `${path}${separator}limit=${pageSize}&offset=${offset}`);
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
  throw new HttpError(409, "La lectura supera el limite verificable. No se entregaran totales parciales.");
}

async function insertRows(rest: RestClient, table: string, rows: JsonRecord[]) {
  if (!rows.length) return [];
  const response = await restFetch(rest, `${rest.url}/rest/v1/${table}`, { method: "POST", headers: { ...serviceHeaders(rest), "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(rows) });
  if (!response.ok) throw new HttpError(response.status, `Error guardando ${table}: ${(await response.text()).slice(0, 400)}`);
  return await response.json() as JsonRecord[];
}

async function upsertRows(rest: RestClient, table: string, rows: JsonRecord[], onConflict: string, ignore = false) {
  if (!rows.length) return [];
  const response = await restFetch(rest, `${rest.url}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
    method: "POST",
    headers: { ...serviceHeaders(rest), "Content-Type": "application/json", Prefer: `${ignore ? "resolution=ignore-duplicates" : "resolution=merge-duplicates"},return=representation` },
    body: JSON.stringify(rows),
  });
  if (!response.ok) throw new HttpError(response.status, `Error consolidando ${table}: ${(await response.text()).slice(0, 400)}`);
  return await response.json() as JsonRecord[];
}

async function upsertRowsSelected(rest: RestClient, table: string, rows: JsonRecord[], onConflict: string, select: string) {
  if (!rows.length) return [];
  const response = await restFetch(rest, `${rest.url}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}&select=${encodeURIComponent(select)}`, {
    method: "POST",
    headers: { ...serviceHeaders(rest), "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(rows),
  });
  if (!response.ok) throw new HttpError(response.status, `Error consolidando ${table}: ${(await response.text()).slice(0, 400)}`);
  return await response.json() as JsonRecord[];
}

async function upsertRowsMinimal(rest: RestClient, table: string, rows: JsonRecord[], onConflict: string) {
  if (!rows.length) return;
  const response = await restFetch(rest, `${rest.url}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
    method: "POST",
    headers: { ...serviceHeaders(rest), "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(rows),
  });
  if (!response.ok) throw new HttpError(response.status, `Error consolidando ${table}: ${(await response.text()).slice(0, 400)}`);
}

async function patchRows(rest: RestClient, table: string, filter: string, row: JsonRecord) {
  const response = await restFetch(rest, `${rest.url}/rest/v1/${table}?${filter}`, { method: "PATCH", headers: { ...serviceHeaders(rest), "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(row) });
  if (!response.ok) throw new HttpError(response.status, `Error actualizando ${table}: ${(await response.text()).slice(0, 400)}`);
  return await response.json() as JsonRecord[];
}

async function deleteRows(rest: RestClient, table: string, filter: string) {
  const response = await restFetch(rest, `${rest.url}/rest/v1/${table}?${filter}`, {
    method: "DELETE",
    headers: { ...serviceHeaders(rest), Prefer: "return=minimal" },
  });
  if (!response.ok) throw new HttpError(response.status, `Error limpiando ${table}: ${(await response.text()).slice(0, 400)}`);
}

async function rpc(rest: RestClient, fn: string, body: JsonRecord) {
  const response = await restFetch(rest, `${rest.url}/rest/v1/rpc/${fn}`, { method: "POST", headers: { ...serviceHeaders(rest), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new HttpError(response.status, String(asObject(result).message || `No se pudo ejecutar ${fn}.`));
  return result;
}

function serviceHeaders(rest: RestClient): Record<string, string> { return { apikey: rest.serviceRoleKey, Authorization: "Bearer " + rest.serviceRoleKey, ...(rest.factoLease ? { "x-facto-sync-run": rest.factoLease.runId, "x-facto-sync-token": rest.factoLease.token } : {}) }; }
function restFetch(rest: RestClient, url: string, init: RequestInit) {
  return rest.bounded ? boundedFactoFetch(url, init, rest.signal) : fetch(url, init);
}
function getRestClient(): RestClient {
  const url = Deno.env.get("SUPABASE_URL")?.replace(/\/+$/, "") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")?.trim() || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() || "";
  if (!url || !anonKey || !serviceRoleKey) throw new HttpError(500, "Faltan variables internas de Supabase.");
  return { url, anonKey, serviceRoleKey };
}

function routeFrom(rawUrl: string) {
  const parts = new URL(rawUrl).pathname.split("/").filter(Boolean);
  const index = parts.lastIndexOf("accounting-center");
  return (index >= 0 ? parts.slice(index + 1) : parts.slice(-1)).join("/") || "bootstrap";
}

function corsHeaders(request: Request) {
  const appUrl = Deno.env.get("CRM_APP_URL")?.trim() || "http://localhost:5173";
  const expected = new URL(appUrl).origin;
  const origin = request.headers.get("origin") || expected;
  return {
    "Access-Control-Allow-Origin": origin === expected ? origin : expected,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-request-id",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

function json(data: unknown, status: number, request: Request) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(request),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
    },
  });
}

async function readJson(request: Request) {
  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new HttpError(400, "El cuerpo debe ser JSON.");
  return payload as JsonRecord;
}

function requiredText(value: unknown, max = 200) { const text = String(value || "").trim(); if (!text) throw new HttpError(400, "Falta un dato obligatorio."); return text.slice(0, max); }
function optionalText(value: unknown, max = 200) { return String(value || "").trim().slice(0, max); }
function requiredUuid(value: unknown) { const text = requiredText(value, 80); if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text)) throw new HttpError(400, "Identificador inválido."); return text; }
function requiredDate(value: unknown) { const text = requiredText(value, 20); if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new HttpError(400, "Fecha inválida."); return text; }
function positiveNumber(value: unknown) { const number = Number(value); if (!Number.isFinite(number) || number <= 0) throw new HttpError(400, "Monto inválido."); return number; }
function numericValue(value: unknown) { const number = Number(value); return Number.isFinite(number) ? number : 0; }
function asObject(value: unknown): JsonRecord { return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {}; }
function numeric(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  let text = String(value ?? "").trim().replace(/[^0-9,.-]/g, "");
  if (!text) return 0;
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? "," : ".";
    text = decimal === "," ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else if (comma >= 0) {
    const decimals = text.length - comma - 1;
    text = decimals > 0 && decimals <= 4 ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else if (dot >= 0) {
    const decimals = text.length - dot - 1;
    if (!(decimals > 0 && decimals <= 4)) text = text.replace(/\./g, "");
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : 0;
}
function first(object: JsonRecord, keys: string[]) { for (const key of keys) if (object[key] !== undefined && object[key] !== null && object[key] !== "") return object[key]; return null; }
function dateValue(value: unknown) {
  const text = String(value || "").trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const local = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (local) return `${local[3]}-${local[2].padStart(2, "0")}-${local[1].padStart(2, "0")}`;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString().slice(0, 10);
}
function dateTimeValue(value: unknown) { const parsed = Date.parse(String(value || "")); return Number.isNaN(parsed) ? null : new Date(parsed).toISOString(); }
function validCurrency(value: unknown) { const text = String(value || "").trim().toUpperCase(); return /^[A-Z]{3}$/.test(text) ? text : null; }
function normalizeText(value: unknown) { return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function sourceType(profile: string) { return profile === "banco_estado" ? "BANCO_ESTADO" : profile === "mercado_pago" ? "MERCADO_PAGO" : "SCOTIABANK"; }
async function sha256Bytes(bytes: Uint8Array) { const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer); return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join(""); }
async function sha256Text(value: string) { return sha256Bytes(new TextEncoder().encode(value)); }
function requestIdToUuid(value: string) { return /^[0-9a-f-]{36}$/i.test(value) ? value : crypto.randomUUID(); }

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
