import type { MercadoPagoConnection } from "../_shared/mercado-pago-contract.ts";

type ConnectionConfig = { accessToken?: string; userId?: string; entityId?: string };
type Dependencies = { fetch?: typeof fetch; timeoutMs?: number; now?: () => Date };
type RecordValue = Record<string, unknown>;

const IDENTITY_URL = "https://api.mercadolibre.com/users/me";
const REPORT_CONFIG_URL = "https://api.mercadopago.com/v1/account/settlement_report/config";
const MAX_RESPONSE_BYTES = 64 * 1024;

export class MercadoPagoConnectionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "MercadoPagoConnectionError";
    this.status = status;
  }
}

// This adapter has no arbitrary URL/method input and never returns provider payloads.
export async function checkMercadoPagoConnection(
  entityId: string,
  config: ConnectionConfig,
  dependencies: Dependencies = {},
): Promise<MercadoPagoConnection> {
  const now = dependencies.now || (() => new Date());
  const empty: MercadoPagoConnection = {
    status: "not_configured", checkedAt: now().toISOString(), mode: "read_only", account: null, reports: null,
  };
  const token = config.accessToken?.trim();
  const userId = config.userId?.trim();
  const boundEntity = config.entityId?.trim();
  if (!token || !userId || !boundEntity) return empty;
  if (entityId !== boundEntity) {
    throw new MercadoPagoConnectionError(403, "Esta conexion de Mercado Pago no corresponde a la empresa seleccionada.");
  }
  if (!/^[1-9]\d{0,19}$/.test(userId) || !/^[\x21-\x7e]{20,2048}$/.test(token)) {
    throw new MercadoPagoConnectionError(503, "La configuracion privada de Mercado Pago necesita revision.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), dependencies.timeoutMs ?? 12_000);
  const fetcher = dependencies.fetch || fetch;
  try {
    const read = async (url: string) => {
      const response = await fetcher(url, {
        method: "GET", redirect: "error", cache: "no-store", signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) throw new MercadoPagoConnectionError(502, "Mercado Pago no acepto la credencial. Administracion debe revisarla.");
        if (response.status === 403) throw new MercadoPagoConnectionError(502, "Mercado Pago no permite consultar este recurso con la credencial configurada.");
        if (response.status === 429) throw new MercadoPagoConnectionError(503, "Mercado Pago limito temporalmente las consultas. Intenta mas tarde.");
        throw new MercadoPagoConnectionError(502, "Mercado Pago no pudo completar la consulta. No se modificaron movimientos.");
      }
      return await boundedJson(response);
    };

    const identity = await read(IDENTITY_URL);
    const actualId = typeof identity.id === "string" ? identity.id
      : typeof identity.id === "number" && Number.isSafeInteger(identity.id) ? String(identity.id) : "";
    if (actualId !== userId || identity.site_id !== "MLC" || (Array.isArray(identity.tags) && identity.tags.includes("test_user"))) {
      throw new MercadoPagoConnectionError(409, "La credencial no corresponde a la cuenta de produccion chilena autorizada. No se consultaron reportes.");
    }
    const reportConfig = await read(REPORT_CONFIG_URL);
    if (!Array.isArray(reportConfig.columns) || !reportConfig.columns.length || !reportConfig.columns.every(column => {
      return column && typeof column === "object" && typeof (column as RecordValue).key === "string";
    })) {
      throw new MercadoPagoConnectionError(502, "Mercado Pago devolvio una configuracion de reportes no reconocida.");
    }
    return {
      status: "verified", checkedAt: now().toISOString(), mode: "read_only",
      account: { id: actualId, siteId: "MLC" },
      reports: { configurationReadVerified: true, includesWithdrawals: typeof reportConfig.include_withdraw === "boolean" ? reportConfig.include_withdraw : null },
    };
  } catch (error) {
    if (error instanceof MercadoPagoConnectionError) throw error;
    // Upstream errors can include authorization headers, URLs or request bodies.
    throw new MercadoPagoConnectionError(controller.signal.aborted ? 504 : 502,
      controller.signal.aborted ? "Mercado Pago no respondio a tiempo. No se modificaron movimientos."
        : "No se pudo verificar Mercado Pago. No se modificaron movimientos.");
  } finally {
    clearTimeout(timeout);
  }
}

async function boundedJson(response: Response): Promise<RecordValue> {
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json") || !response.body) {
    await response.body?.cancel();
    throw new MercadoPagoConnectionError(502, "Mercado Pago devolvio una respuesta no reconocida.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new MercadoPagoConnectionError(502, "La respuesta de Mercado Pago excedio el limite de seguridad.");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new MercadoPagoConnectionError(502, "Mercado Pago devolvio una respuesta no reconocida.");
  }
  return parsed as RecordValue;
}
