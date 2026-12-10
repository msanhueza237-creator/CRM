import * as XLSX from "npm:xlsx@0.18.5";
import { MAX_SPREADSHEET_COLUMNS, MAX_SPREADSHEET_ROWS, parseSpreadsheetTables } from "./spreadsheet-extraction.ts";

export function isProductSpreadsheet(mimeType: string, documentType: string) {
  return ["application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv", "application/csv"].includes(mimeType)
    && ["proforma", "purchase_order", "commercial_invoice", "packing_list"].includes(documentType);
}

export function readProductSpreadsheet(bytes: Uint8Array, documentType: string) {
  if (bytes.byteLength > 8 * 1024 * 1024) throw new Error("La lectura directa admite hasta 8 MB. Divide el Excel; no se importo parcialmente.");
  const workbook = XLSX.read(bytes, { type: "array", raw: true, cellFormula: true, cellHTML: false,
    cellStyles: false, cellText: false, sheetStubs: true, bookVBA: false, sheetRows: MAX_SPREADSHEET_ROWS + 1 });
  if (workbook.SheetNames.length > 20) throw new Error("El libro supera 20 hojas. Divide el documento.");
  const sheets = workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const ref = sheet["!fullref"] || sheet["!ref"];
    if (!ref) return { name, rows: [] };
    const range = XLSX.utils.decode_range(ref);
    if (range.e.r >= MAX_SPREADSHEET_ROWS || range.e.c >= MAX_SPREADSHEET_COLUMNS) throw new Error(`La hoja ${name} supera 550 filas o 60 columnas. No se importo parcialmente.`);
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || !cell || typeof cell !== "object") continue;
      if (cell.t === "e" || (cell.f && (cell.t === "z" || cell.v === undefined || cell.v === null || cell.v === ""))) {
        throw new Error(`${name}!${address}: formula sin resultado guardado o con error. Recalcula y guarda el archivo en Excel.`);
      }
    }
    return { name, rows: XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: true, range: 0 }) as unknown[][] };
  });
  return parseSpreadsheetTables(sheets, documentType);
}
