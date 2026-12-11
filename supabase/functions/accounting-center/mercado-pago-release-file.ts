import * as XLSX from "npm:xlsx@0.18.5";
import { analyzeReleaseRecords, RELEASE_COLUMNS } from "./mercado-pago-release.ts";
import type { MercadoPagoReleaseReport } from "../_shared/mercado-pago-contract.ts";

export async function readReleaseFile(bytes: Uint8Array, report: MercadoPagoReleaseReport) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.includes("\u0000")) throw new Error("Archivo no reconocido como CSV.");
  const workbook = XLSX.read(text, { type: "string", raw: true, FS: ";" });
  if (workbook.SheetNames.length !== 1) throw new Error("Reporte con varias hojas no admitido.");
  const matrix = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1, raw: false, defval: "", blankrows: false });
  const headers = matrix.shift()?.map(value => String(value).replace(/^\uFEFF/, "").trim()) || [];
  if (new Set(headers).size !== headers.length || RELEASE_COLUMNS.some(column => !headers.includes(column))) throw new Error("Faltan columnas verificables del reporte Liberaciones.");
  return analyzeReleaseRecords(matrix.map(row => {
    if (row.length !== headers.length) throw new Error("Fila truncada o con columnas diferentes al encabezado.");
    return Object.fromEntries(headers.map((header, i) => [header, String(row[i] ?? "")]));
  }), report);
}
