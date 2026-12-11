import { MercadoPagoConnectionError } from "./mercado-pago-connection.ts";
import { RELEASE_COLUMNS } from "./mercado-pago-release.ts";
import type { MercadoPagoReleaseReport } from "../_shared/mercado-pago-contract.ts";

type Config = { accessToken?: string; userId?: string; entityId?: string };
type RecordValue = Record<string, unknown>;
const base = "https://api.mercadopago.com";
const reportBase = "/v1/account/release_report";
function fail(message: string, status = 502): never { throw new MercadoPagoConnectionError(status, message); }
function object(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Respuesta de Mercado Pago no reconocida.");
  return value as RecordValue;
}
function id(value: unknown) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) fail("Identificador de Mercado Pago no verificable.");
  const result = String(value ?? "");
  if (!/^[1-9]\d{0,19}$/.test(result)) fail("Identificador de Mercado Pago no verificable.");
  return result;
}

export async function releaseReportSession(entityId: string, config: Config, fetcher: typeof fetch = fetch) {
  const token = config.accessToken?.trim(), userId = config.userId?.trim();
  if (!token || !userId || !config.entityId) fail("Conexion privada de Mercado Pago pendiente.", 503);
  if (entityId !== config.entityId) fail("La conexion no corresponde a esta empresa.", 403);
  if (!/^[\x21-\x7e]{20,2048}$/.test(token) || id(userId) !== userId) fail("Configuracion privada invalida.", 503);
  async function read(path: string, maxBytes = 2 * 1024 * 1024): Promise<Uint8Array> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetcher(`${base}${path}`, { method: "GET", redirect: "error", cache: "no-store", signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, Accept: path.endsWith(".csv") ? "text/csv" : "application/json" } });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403) fail("Mercado Pago no autorizo la consulta. Administracion debe revisar la credencial.");
        if (response.status === 429) fail("Mercado Pago limito las consultas. Intenta mas tarde.", 503);
        fail("Mercado Pago no pudo entregar el reporte. No se aplicaron movimientos.");
      }
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const next = await reader.read(); if (next.done) break;
          length += next.value.byteLength;
          if (length > maxBytes) { await reader.cancel(); fail("Reporte demasiado grande. No se aceptara una lectura parcial."); }
          chunks.push(next.value);
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(length); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return bytes;
    } catch (error) {
      if (error instanceof MercadoPagoConnectionError) throw error;
      fail(controller.signal.aborted ? "Mercado Pago no respondio a tiempo. No se aplicaron movimientos." : "No se pudo consultar Mercado Pago.", controller.signal.aborted ? 504 : 502);
    } finally { clearTimeout(timeout); }
  }
  async function json(path: string) {
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await read(path))) as unknown; }
    catch (error) { if (error instanceof MercadoPagoConnectionError) throw error; fail("Respuesta de Mercado Pago no reconocida."); }
  }
  const identity = object(await json("/users/me"));
  if (id(identity.id) !== userId || identity.site_id !== "MLC" || (Array.isArray(identity.tags) && identity.tags.includes("test_user"))) {
    fail("La credencial no corresponde a la cuenta chilena de produccion autorizada.", 409);
  }
  const configuration = object(await json(`${reportBase}/config`));
  const columns = Array.isArray(configuration.columns) ? configuration.columns.map(column => object(column).key) : [];
  if (configuration.include_withdrawal_at_end !== true || configuration.check_available_balance !== true
    || configuration.separator !== ";" || RELEASE_COLUMNS.some(column => !columns.includes(column))) {
    fail("La configuracion de Liberaciones no acredita retiros, moneda y saldos completos. No se habilita su lectura contable.", 409);
  }
  async function list(): Promise<MercadoPagoReleaseReport[]> {
    const reports: MercadoPagoReleaseReport[] = [], seen = new Set<string>();
    for (let offset = 0; offset < 5000; offset += 50) {
      const page = object(await json(`${reportBase}/search?limit=50&offset=${offset}`));
      const paging = object(page.paging), results = page.results;
      if (!Array.isArray(results) || !Number.isSafeInteger(paging.total) || Number(paging.total) < 0 || results.length > 50) fail("Listado de reportes incompleto.");
      if (Number(paging.offset) !== offset || Number(paging.total) > 5000) fail("Paginacion de reportes no verificable.");
      for (const value of results) {
        const row = object(value), reportId = id(row.id);
        if (seen.has(reportId)) fail("Mercado Pago repitio una pagina. No se mostraran totales parciales.");
        seen.add(reportId);
        if (id(row.user_id) !== userId) fail("Un reporte pertenece a otra cuenta.", 409);
        if (row.currency_id !== "CLP" || row.format !== "CSV") continue;
        const fileName = String(row.file_name || "");
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,200}\.csv$/.test(fileName)) fail("Nombre de archivo no seguro.");
        const beginDate = String(row.begin_date || ""), endDate = String(row.end_date || "");
        if (!Number.isFinite(Date.parse(beginDate)) || !Number.isFinite(Date.parse(endDate)) || Date.parse(endDate) < Date.parse(beginDate)) fail("Periodo del reporte no verificable.");
        reports.push({ id: reportId, userId, accountId: id(row.account_id), fileName, beginDate, endDate, status: String(row.status || "unknown"), currency: "CLP" });
      }
      if (offset + results.length >= Number(paging.total)) return reports.sort((a, b) => b.beginDate.localeCompare(a.beginDate));
      if (results.length !== 50) fail("Listado truncado de reportes.");
    }
    return fail("Demasiados reportes para una lectura completa.");
  }
  return {
    userId, list,
    async download(reportId: string) {
      const reports = await list();
      const report = reports.find(item => item.id === reportId);
      if (!report || report.status !== "enabled") fail("El reporte no esta terminado o ya no esta disponible.", 409);
      // Only a filename from the authenticated provider list can become a download path.
      return { report, bytes: await read(`${reportBase}/${encodeURIComponent(report.fileName)}`, 10 * 1024 * 1024) };
    },
  };
}
