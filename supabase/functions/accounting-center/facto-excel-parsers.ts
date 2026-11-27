import * as XLSX from "npm:xlsx@0.18.5";
import { bankMoney as money, bankIsoDate as isoDate } from "./bank-normalizers.ts";

export type FactoExcelProfile =
  | "facto_unpaid_documents"
  | "facto_checks_banco_estado"
  | "facto_cash"
  | "facto_cash_scotiabank"
  | "facto_cash_mercado_pago";

export type FactoExcelRow = {
  row_number: number;
  kind: "document_balance" | "check" | "payment_event";
  fingerprint: string;
  errors: string[];
  data: Record<string, unknown>;
  raw: Record<string, unknown>;
};

export type FactoExcelPreview = {
  profile: FactoExcelProfile;
  source_type: "COLLECTIONS" | "CHECKS" | "PAYMENTS";
  rows: FactoExcelRow[];
  warnings: string[];
  summary: Record<string, unknown>;
};

export async function parseFactoExcelWorkbook(bytes: Uint8Array, requestedProfile?: string): Promise<FactoExcelPreview> {
  const workbook = XLSX.read(bytes, { type: "array", cellDates: true, raw: false });
  const profile = detectProfile(workbook, requestedProfile);
  const parsed = profile === "facto_unpaid_documents"
    ? parseBalanceSheets(workbook, profile)
    : profile === "facto_checks_banco_estado"
    ? parseCheckSheets(workbook, profile)
    : parseCash(sheetRows(workbook), profile);
  parsed.rows = await Promise.all(parsed.rows.map(async (row) => ({
    ...row,
    // The same payment may appear in the general cash ledger and in a
    // channel-specific export. The business fingerprint must not depend on
    // the workbook profile, otherwise the event would be duplicated.
    fingerprint: await sha256(canonicalFingerprint(row)),
  })));
  return parsed;
}

function detectProfile(workbook: XLSX.WorkBook, requested?: string): FactoExcelProfile {
  const normalized = normalizeText(requested || "");
  if (normalized && normalized !== "auto") {
    const allowed = new Set<FactoExcelProfile>([
      "facto_unpaid_documents",
      "facto_checks_banco_estado",
      "facto_cash",
      "facto_cash_scotiabank",
      "facto_cash_mercado_pago",
    ]);
    if (allowed.has(requested as FactoExcelProfile)) return requested as FactoExcelProfile;
  }
  const rows = workbook.SheetNames.flatMap((name) => sheetRows(workbook, 30, name));
  const header = rows.flat().map(normalizeText).join("|");
  if (findGenericDocumentHeader(rows) >= 0 || (header.includes("impago") && header.includes("emisor receptor"))) return "facto_unpaid_documents";
  if (findCheckHeader(rows) >= 0 || header.includes("numero cheque") || (header.includes("fecha cobro") && header.includes("rut emisor"))) return "facto_checks_banco_estado";
  if (header.includes("metodo de pago") && header.includes("valor")) return "facto_cash";
  throw new Error("No se reconoció esta planilla Facto. Selecciona el tipo de respaldo antes de previsualizar.");
}

function parseBalanceSheets(workbook: XLSX.WorkBook, profile: FactoExcelProfile): FactoExcelPreview {
  const results: FactoExcelPreview[] = [];
  let offset = 0;
  for (const name of workbook.SheetNames) {
    const rows = sheetRows(workbook, undefined, name, true);
    if (findBalanceHeader(rows) < 0) {
      if (rows.some((row) => row.some((cell) => documentDirection(String(cell || ""))))) {
        throw new Error(`La hoja ${name} contiene documentos sin un encabezado válido. No se omitirá esa información.`);
      }
      continue;
    }
    const result = parseBalances(rows, profile);
    for (const row of result.rows) {
      row.data.source_sheet = name;
      row.data.source_row = row.row_number;
      row.row_number += offset;
    }
    offset += rows.length;
    results.push(result);
  }
  if (!results.length) throw new Error("No se encontró el encabezado de documentos pendientes Facto.");
  const rows = results.flatMap((result) => result.rows);
  const seen = new Set<string>();
  for (const row of rows) {
    const identity = [row.data.direction, row.data.document_type, row.data.document_number,
      row.data.counterpart_tax_id || normalizeText(row.data.counterpart_name)].join("|");
    if (seen.has(identity)) row.errors.push("Documento repetido en el archivo. Revisa las hojas antes de confirmar.");
    seen.add(identity);
  }
  const summary: Record<string, unknown> = { sheets: results.length };
  for (const result of results) {
    for (const [key, value] of Object.entries(result.summary)) {
      if (typeof value === "number") summary[key] = Number(summary[key] || 0) + value;
    }
  }
  const generic = results.some((result) => result.summary.preview_only === true);
  if (generic) Object.assign(summary, genericDocumentPreviewPolicy());
  return { profile, source_type: "COLLECTIONS", rows, summary,
    warnings: generic ? [...new Set(results.flatMap((result) => result.warnings))] : results[0].warnings };

}

function parseBalances(rows: unknown[][], profile: FactoExcelProfile): FactoExcelPreview {
  const headerIndex = findBalanceHeader(rows);
  if (headerIndex < 0) throw new Error("No se encontró el encabezado de documentos pendientes Facto.");
  let sourceHeader = rows[headerIndex];
  let header = sourceHeader.map(normalizeText);
  let generic = findGenericDocumentHeader([sourceHeader]) === 0;
  let includesGeneric = generic;
  if (generic) assertUniqueGenericHeaders(header);
  const parsed: FactoExcelRow[] = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    if (findBalanceHeader([rows[index]]) === 0) {
      sourceHeader = rows[index];
      header = sourceHeader.map(normalizeText);
      generic = findGenericDocumentHeader([sourceHeader]) === 0;
      includesGeneric ||= generic;
      if (generic) assertUniqueGenericHeaders(header);
      continue;
    }
    const sourceRaw = rowObject(header, rows[index]);
    const raw = generic ? genericDocumentAliases(sourceRaw) : sourceRaw;
    const documentTypeLabel = textAt(raw, "tipo documento");
    const documentNumber = textAt(raw, "numero");
    const issuedOn = isoDate(raw.fecha);
    const total = money(raw.total);
    if (!documentTypeLabel && !documentNumber && total === 0 && (!generic || !rows[index].some((cell) => String(cell ?? "").trim()))) continue;
    const paid = Math.max(0, money(raw.pagado));
    const reportedBalance = Math.max(0, money(raw.impago));
    const direction = documentDirection(documentTypeLabel);
    const documentType = normalizedDocumentType(documentTypeLabel);
    const balanceKind = openBalanceKind(direction, documentType);
    const errors: string[] = [];
    if (!documentNumber) errors.push("Número de documento faltante.");
    if (!textAt(raw, "emisor receptor")) errors.push("Contraparte faltante.");
    if (direction === "purchase" && !normalizeText(documentTypeLabel).includes("extranjera") && !textAt(raw, "rut")) errors.push("RUT del proveedor faltante.");
    if (["total", "pagado", "impago"].some((key) => !validAmount(raw[key]))) errors.push("Monto faltante o inválido.");
    if (money(raw.pagado) < 0 || money(raw.impago) < 0) errors.push("Pagado e impago no pueden ser negativos.");
    if (generic && ["total neto", "total impuestos"].some((key) => !validAmount(sourceRaw[key]))) {
      errors.push("Monto neto o impuestos totales faltante o inválido.");
    }
    if (!issuedOn) errors.push("Fecha inválida.");
    if (!direction) errors.push("No se reconoció si el documento es emitido o recibido.");
    if (total <= 0 && !normalizeText(documentTypeLabel).includes("nota de credito") && !isFactoDispatchGuide(documentType)) errors.push("Total inválido.");
    if (total > 0 && Math.abs(total - paid - reportedBalance) > 2) errors.push("Pagado más impago no coincide con el total.");
    parsed.push({
      row_number: index + 1,
      kind: "document_balance",
      fingerprint: "",
      errors,
      data: {
        document_type_label: documentTypeLabel,
        document_type: documentType,
        direction,
        balance_kind: balanceKind,
        issued_on: issuedOn,
        document_number: documentNumber,
        counterpart_name: textAt(raw, "emisor receptor"),
        counterpart_tax_id: normalizeTaxId(textAt(raw, "rut")),
        net_clp: money(raw.neto),
        exempt_clp: generic ? null : money(raw.exento),
        tax_clp: generic ? null : money(raw.iva),
        other_taxes_clp: generic ? null : money(raw["otros impuestos"]),
        ...(generic ? {
          source_format: "facto_generic_documents_v1",
          taxes_total_clp: validAmount(sourceRaw["total impuestos"]) ? money(sourceRaw["total impuestos"]) : null,
          tax_breakdown_status: "aggregate_only",
          // Keep the original labels and every cell. Payment details are evidence,
          // not bank reconciliation or individual payment events.
          source_record: { headers: [...sourceHeader], values: [...rows[index]] },
        } : {}),
        total_clp: total,
        reported_paid_clp: paid,
        reported_balance_clp: reportedBalance,
        salesperson: textAt(raw, "nombre vendedor"),
        phone: textAt(raw, "telefono"),
        district: textAt(raw, "comuna"),
        city: textAt(raw, "ciudad"),
        source_status: textAt(raw, "estado op documento"),
      },
      raw: sourceRaw,
    });
  }
  return {
    profile,
    source_type: "COLLECTIONS",
    rows: parsed,
    warnings: [
      "Los saldos se registran como informados por Facto; la cartola bancaria confirmará los pagos.",
      "Las notas de crédito permanecen como evidencia documental y nunca se convierten en una cuenta por cobrar o pagar positiva.",
      "Las guías de despacho se conservan solo como respaldo informativo; la deuda corresponde a la factura relacionada.",
      ...(includesGeneric ? [
        "Listado general de documentos: solo previsualización. No acredita una cartera completa ni permite cerrar documentos ausentes.",
        "Total Impuestos es un agregado: IVA, exentos y otros impuestos permanecen sin desglose.",
      ] : []),
    ],
    summary: {
      ...(includesGeneric ? genericDocumentPreviewPolicy() : {}),
      total_clp: sum(parsed, "total_clp"),
      reported_paid_clp: sum(parsed, "reported_paid_clp"),
      reported_balance_clp: sum(parsed, "reported_balance_clp"),
      receivables_documents: parsed.filter((row) => row.data.balance_kind === "receivable").length,
      receivables_total_clp: parsed.filter((row) => row.data.balance_kind === "receivable").reduce((total, row) => total + Number(row.data.reported_balance_clp || 0), 0),
      payables_documents: parsed.filter((row) => row.data.balance_kind === "payable").length,
      payables_total_clp: parsed.filter((row) => row.data.balance_kind === "payable").reduce((total, row) => total + Number(row.data.reported_balance_clp || 0), 0),
      adjustment_documents: parsed.filter((row) => row.data.balance_kind === "adjustment").length,
      informational_documents: parsed.filter((row) => row.data.balance_kind === "informational").length,
    },
  };
}

// This signature is deliberately exact after accent/punctuation normalization.
// It cannot confuse Total Documento, Total Neto and Total Impuestos.
function findGenericDocumentHeader(rows: unknown[][]) {
  const required = ["documento", "fecha doc", "folio documento", "razon social", "rut",
    "total neto", "total impuestos", "total documento", "pagado", "impago"];
  return rows.findIndex((row) => {
    const normalized = row.map(normalizeText);
    return required.every((name) => normalized.includes(name));
  });
}

function findBalanceHeader(rows: unknown[][]) {
  return rows.findIndex((row) => findGenericDocumentHeader([row]) === 0
    || findHeader([row], ["tipo documento", "numero", "emisor receptor", "total", "pagado", "impago"]) === 0);
}

function assertUniqueGenericHeaders(header: string[], label = "El listado general Facto") {
  const labels = header.filter(Boolean);
  if (new Set(labels).size !== labels.length) {
    throw new Error(`${label} contiene encabezados repetidos. No se adivinará qué columna usar.`);
  }
}

function genericDocumentAliases(raw: Record<string, unknown>): Record<string, unknown> {
  return { ...raw,
    "tipo documento": raw.documento,
    "numero": raw["folio documento"],
    "emisor receptor": raw["razon social"],
    "fecha": raw["fecha doc"],
    "total": raw["total documento"],
    "neto": raw["total neto"],
    "nombre vendedor": raw.vendedor,
  };
}

function genericDocumentPreviewPolicy() {
  return {
    source_format: "facto_generic_documents_v1",
    preview_only: true,
    portfolio_complete: false,
    receivables_complete: false,
    payables_complete: false,
    allow_absent_closure: false,
  };
}

function parseCheckSheets(workbook: XLSX.WorkBook, profile: FactoExcelProfile): FactoExcelPreview {
  const parsed: FactoExcelRow[] = [];
  let offset = 0;
  for (const name of workbook.SheetNames) {
    const rows = sheetRows(workbook, undefined, name, true);
    const hasHeader = findCheckHeader(rows) >= 0;
    if (!hasHeader) {
      if (rows.filter((row) => row.filter((cell) => String(cell ?? "").trim()).length >= 4).length) {
        throw new Error(`La hoja ${name} contiene datos sin un encabezado de cheques Facto reconocible.`);
      }
      continue;
    }
    const result = parseChecks(rows, profile);
    for (const row of result.rows) {
      row.data.source_sheet = name;
      row.data.source_row = row.row_number;
      row.row_number += offset;
      parsed.push(row);
    }
    offset += rows.length;
  }
  if (!parsed.length) throw new Error("El archivo no contiene cheques Facto. La cartera existente se conserva.");
  const seen = new Set<string>();
  for (const row of parsed) {
    const identity = [normalizeText(row.data.issuer_bank), row.data.check_number, row.data.received_on,
      row.data.customer_tax_id || normalizeText(row.data.customer_name), row.data.source_document_number].join("|");
    if (seen.has(identity)) row.errors.push("Asignación de cheque repetida en el archivo. Revisa las hojas antes de confirmar.");
    seen.add(identity);
  }
  return {
    profile, source_type: "CHECKS", rows: parsed,
    summary: {
      amount_clp: sum(parsed, "amount_clp"), settlement_institution: "BancoEstado",
      ...factoCheckStatusSummary(parsed.map((row) => row.data)),
    },
    warnings: [
      "Se actualizan los cheques incluidos. Los ausentes se conservan: su ausencia no acredita un cobro.",
      "El estado Facto no confirma disponibilidad bancaria. Los cobros conciliados y estados manuales se conservan.",
    ],
  };
}

function parseChecks(rows: unknown[][], profile: FactoExcelProfile): FactoExcelPreview {
  const headerIndex = findCheckHeader(rows);
  if (headerIndex < 0) throw new Error("No se encontró el encabezado del listado de cheques Facto.");
  let header = rows[headerIndex].map(normalizeText);
  assertUniqueGenericHeaders(header, "El listado de cheques Facto");
  const parsed: FactoExcelRow[] = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    if (findCheckHeader([rows[index]]) === 0) {
      header = rows[index].map(normalizeText);
      assertUniqueGenericHeaders(header, "El listado de cheques Facto");
      continue;
    }
    if (!rows[index].some((cell) => String(cell ?? "").trim())) continue;
    const raw = rowObject(header, rows[index]);
    const checkNumber = textAt(raw, "numero");
    const amount = money(raw.monto);
    if (!checkNumber && !textAt(raw, "numero documento") && /^(sub)?total( general| cheques)?$/.test(normalizeText(rows[index].find((cell) => String(cell ?? "").trim())))) continue;
    const receivedOn = isoDate(raw.fecha);
    const dueOn = isoDate(raw["fecha cobro"]);
    const errors: string[] = [];
    if (!checkNumber) errors.push("Número de cheque faltante.");
    if (!textAt(raw, "banco")) errors.push("Banco emisor faltante.");
    if (!textAt(raw, "nombre titular") && !textAt(raw, "razon social receptor")) errors.push("Titular del cheque faltante.");
    if (!receivedOn) errors.push("Fecha del cheque inválida.");
    if (String(raw["fecha cobro"] ?? "").trim() && !dueOn) errors.push("Fecha de cobro inválida.");
    if (!validAmount(raw.monto) || amount <= 0) errors.push("Monto inválido.");
    const customerTaxId = checkTaxId(raw, "receptor", errors);
    const issuerTaxId = checkTaxId(raw, "emisor", errors);
    if (!["activo", "inactivo"].includes(normalizeText(raw["activo inactivo"]))) errors.push("Estado Activo/Inactivo faltante o desconocido.");
    const direction = normalizeText(raw["receptor emisor"]);
    if (direction && direction !== "receptor") errors.push("El cheque no corresponde a un documento recibido en cartera. Revisa Receptor/Emisor.");
    parsed.push({
      row_number: index + 1,
      kind: "check",
      fingerprint: "",
      errors,
      data: {
        customer_name: textAt(raw, "nombre titular") || textAt(raw, "razon social receptor"),
        customer_tax_id: customerTaxId,
        issuer_bank: textAt(raw, "banco") || "Banco no informado",
        settlement_institution: "BancoEstado",
        received_on: receivedOn,
        due_on: dueOn,
        source_status: textAt(raw, "activo inactivo"),
        source_document_number: textAt(raw, "numero documento"),
        check_number: checkNumber,
        amount_clp: amount,
        document_type_label: textAt(raw, "tipo"),
        issuer_name: textAt(raw, "razon social emisor"),
        issuer_tax_id: issuerTaxId,
        detail: textAt(raw, "detalle"),
      },
      raw,
    });
  }
  return {
    profile,
    source_type: "CHECKS",
    rows: parsed,
    warnings: ["Los cheques quedan pendientes de confirmación contra la futura cartola de BancoEstado."],
    summary: { amount_clp: sum(parsed, "amount_clp"), settlement_institution: "BancoEstado" },
  };
}

function checkTaxId(raw: Record<string, unknown>, party: "receptor" | "emisor", errors: string[]) {
  const values = [`rut ${party}`, `identificador ${party}`]
    .map((key) => normalizeTaxId(textAt(raw, key))).filter(Boolean);
  if (new Set(values).size > 1) errors.push(`RUT e Identificador ${party} no coinciden.`);
  return values[0] || "";
}

export function factoCheckStatusSummary(rows: Record<string, unknown>[]) {
  const active = rows.filter((row) => normalizeText(row.source_status) === "activo");
  const inactive = rows.filter((row) => normalizeText(row.source_status) === "inactivo");
  return {
    active_rows: active.length,
    inactive_rows: inactive.length,
    active_amount_clp: active.reduce((total, row) => total + Number(row.amount_clp || 0), 0),
    inactive_amount_clp: inactive.reduce((total, row) => total + Number(row.amount_clp || 0), 0),
  };
}

function findCheckHeader(rows: unknown[][]) {
  return rows.findIndex((row) => {
    const cells = row.map(normalizeText);
    return ["nombre titular", "banco", "numero documento", "numero", "fecha", "fecha cobro", "monto"].every((key) => cells.includes(key));
  });
}

function parseCash(rows: unknown[][], profile: FactoExcelProfile): FactoExcelPreview {
  const headerIndex = findHeader(rows, ["fecha", "hora", "tipo documento", "numero documento", "metodo de pago", "valor"]);
  if (headerIndex < 0) throw new Error("No se encontró el encabezado de movimientos de caja Facto.");
  const header = rows[headerIndex].map(normalizeText);
  const parsed: FactoExcelRow[] = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const raw = rowObject(header, rows[index]);
    const amountSigned = money(raw.valor);
    const documentTypeLabel = textAt(raw, "tipo documento");
    const documentNumber = textAt(raw, "numero documento");
    const eventDate = isoDate(raw.fecha);
    if (!eventDate && !documentNumber && amountSigned === 0) continue;
    const direction = paymentDirection(documentTypeLabel, amountSigned);
    const errors: string[] = [];
    if (!eventDate) errors.push("Fecha inválida.");
    if (amountSigned === 0) errors.push("Monto igual a cero.");
    const method = textAt(raw, "metodo de pago");
    parsed.push({
      row_number: index + 1,
      kind: "payment_event",
      fingerprint: "",
      errors,
      data: {
        event_date: eventDate,
        event_time: normalizeTime(raw.hora),
        direction,
        document_type_label: documentTypeLabel,
        document_type: normalizedDocumentType(documentTypeLabel),
        document_number: documentNumber,
        payment_method: method,
        responsible: textAt(raw, "encargado"),
        amount_clp: Math.abs(amountSigned),
        signed_amount_clp: amountSigned,
        expected_institution: expectedInstitution(profile, method),
      },
      raw,
    });
  }
  return {
    profile,
    source_type: "PAYMENTS",
    rows: parsed,
    warnings: ["Estos son eventos de pago Facto, no movimientos bancarios. Quedarán pendientes de conciliación con cartolas."],
    summary: {
      receipts_clp: parsed.filter((row) => row.data.direction === "receipt").reduce((total, row) => total + Number(row.data.amount_clp || 0), 0),
      payments_clp: parsed.filter((row) => row.data.direction === "payment").reduce((total, row) => total + Number(row.data.amount_clp || 0), 0),
    },
  };
}

function canonicalFingerprint(row: FactoExcelRow) {
  const data = row.data;
  if (row.kind === "document_balance") return [data.direction, data.document_type, data.document_number, data.counterpart_tax_id, data.total_clp, data.reported_paid_clp, data.reported_balance_clp].join("|");
  if (row.kind === "check") return [normalizeText(data.issuer_bank), data.check_number, data.received_on, data.due_on, data.source_document_number, data.amount_clp, data.customer_tax_id, normalizeText(data.customer_name), normalizeText(data.source_status)].join("|");
  return [data.event_date, data.event_time, data.direction, data.document_type, data.document_number, data.amount_clp, normalizeText(data.payment_method)].join("|");
}

function expectedInstitution(profile: FactoExcelProfile, method: string) {
  if (profile === "facto_cash_scotiabank") return "Scotiabank";
  if (profile === "facto_cash_mercado_pago" || normalizeText(method).includes("mercado pago") || normalizeText(method).includes("automatico api")) return "Mercado Pago";
  if (normalizeText(method).includes("cheque")) return "BancoEstado";
  return null;
}

function documentDirection(label: string) {
  const value = normalizeText(label);
  if (value.includes("emitida")) return "sale";
  if (value.includes("recibida") || value.includes("extranjera")) return "purchase";
  return null;
}

function paymentDirection(label: string, amount: number) {
  const normalized = normalizeText(label);
  if (normalized.includes("nota de credito") || normalized.includes("nota de debito")) return "adjustment";
  const direction = documentDirection(label);
  if (direction === "sale") return amount < 0 ? "adjustment" : "receipt";
  if (direction === "purchase") return amount < 0 ? "payment" : "payment";
  return amount >= 0 ? "receipt" : "payment";
}

function normalizedDocumentType(label: string) {
  const value = normalizeText(label);
  const direction = value.includes("emitida") ? "sales" : value.includes("recibida") || value.includes("extranjera") ? "purchase" : "other";
  if (isFactoDispatchGuide("", label)) return `${direction}_dispatch_guide`;
  if (value.includes("nota de credito")) return `${direction}_credit_note`;
  if (value.includes("nota de debito")) return `${direction}_debit_note`;
  if (value.includes("boleta") && value.includes("exenta")) return `${direction}_exempt_receipt`;
  if (value.includes("boleta")) return `${direction}_receipt`;
  if (value.includes("factura") && value.includes("exenta")) return `${direction}_exempt_invoice`;
  if (value.includes("factura")) return `${direction}_invoice`;
  return `${direction}_document`;
}

function openBalanceKind(direction: string | null, documentType: string) {
  if (isFactoDispatchGuide(documentType)) return "informational";
  if (documentType.endsWith("_credit_note")) return "adjustment";
  if (documentType.endsWith("_receipt") || documentType.endsWith("_exempt_receipt")) return "informational";
  if (direction === "sale") return "receivable";
  if (direction === "purchase") return "payable";
  return "informational";
}

export function isFactoDispatchGuide(documentType: unknown, label: unknown = "") {
  return String(documentType || "").endsWith("_dispatch_guide")
    || normalizeText(`${documentType || ""} ${label || ""}`).includes("guia de despacho");
}

function sheetRows(workbook: XLSX.WorkBook, maxRows?: number, sheetName = workbook.SheetNames[0], raw = false): unknown[][] {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw, range: maxRows ? `A1:ZZ${maxRows}` : undefined }) as unknown[][];
}

function findHeader(rows: unknown[][], required: string[]) {
  return rows.findIndex((row) => {
    const normalized = row.map(normalizeText);
    return required.every((label) => normalized.some((cell) => cell.includes(normalizeText(label))));
  });
}

function rowObject(header: string[], row: unknown[]) {
  return Object.fromEntries(header.map((name, index) => [name || `col_${index + 1}`, row[index]]));
}

function textAt(row: Record<string, unknown>, key: string) {
  return String(row[normalizeText(key)] ?? "").trim();
}

function normalizeText(value: unknown) {
  return String(value ?? "")
    .replace(/n[�\uFFFD]\s*mero/gi, "numero")
    .replace(/raz[�\uFFFD]\s*n/gi, "razon")
    .replace(/m[�\uFFFD]\s*todo/gi, "metodo")
    .replace(/electr[�\uFFFD]\s*nica/gi, "electronica")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeTaxId(value: string) {
  return value.toUpperCase().replace(/[^0-9K]/g, "");
}

function validAmount(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value);
  return /^-?(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2})?$/.test(String(value ?? "").replace(/CLP|\$|\s/gi, ""));
}

function normalizeTime(value: unknown) {
  const text = String(value ?? "").trim();
  const match = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  return match ? `${match[1].padStart(2, "0")}:${match[2]}:${match[3] || "00"}` : null;
}

function sum(rows: FactoExcelRow[], field: string) {
  return rows.reduce((total, row) => total + Number(row.data[field] || 0), 0);
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
