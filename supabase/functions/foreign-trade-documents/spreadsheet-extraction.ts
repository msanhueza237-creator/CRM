import type { JsonRecord } from "./extraction-logic.ts";

export const SPREADSHEET_EXTRACTION_VERSION = "spreadsheet_cells_v2_quotes";
export const MAX_SPREADSHEET_ROWS = 550;
export const MAX_SPREADSHEET_COLUMNS = 60;
export type SpreadsheetSheet = { name: string; rows: unknown[][] };

type Field = "name" | "sku" | "currency" | "quantity" | "unit_price" | "total_price" | "box_count"
  | "quantity_per_box" | "box_weight" | "gross_weight_kg" | "net_weight_kg"
  | "cbm_total" | "cbm_per_box" | "dimensions" | "length" | "width" | "height";
type Columns = Partial<Record<Field, number>>;
const aliases: Record<Field, RegExp> = {
  name: /^(product|product name|description|item description|descripcion|producto|nombre|nombre producto|articulo)$/,
  sku: /^(sku|item code|product code|codigo|codigo producto|referencia|model|modelo)$/,
  currency: /^(currency|moneda)$/,
  quantity: /^(quantity|qty|q ty|cantidad|cant|total pcs|pcs)$/,
  unit_price: /^(unit price(?: usd| clp| eur)?(?: (?:pcs|pc|unit))?|price(?: usd| clp| eur)?|precio unitario(?: usd| clp| eur)?|precio neto unitario|precio unit|precio|fob(?! total)(?: .+)?)$/,
  total_price: /^(fob total|total fob|total price|amount(?: usd| clp| eur)?|importe|total importe|total usd|total clp|total eur|total precio|precio total)$/,
  box_count: /^(total ctns?|ctns?|cartons?|boxes|total boxes|cajas|total cajas|bultos)$/,
  quantity_per_box: /^(pcs ctn|pcs carton|quantity per box|qty ctn|unidades por caja|cantidad por caja|pcs box)$/,
  box_weight: /^(w ctn|weight ctn|weight per carton|peso caja|peso por caja)$/,
  gross_weight_kg: /^(total g w|g w|gross weight(?: kg)?|total gross weight|peso bruto(?: kg)?)$/,
  net_weight_kg: /^(total n w|n w|net weight(?: kg)?|peso neto(?: kg)?)$/,
  cbm_total: /^(total cbm|cbm total|cbm|total m3|m3|volumen(?: total)?(?: m3)?)$/,
  cbm_per_box: /^(cbm ctn|cbm per carton|cbm por caja|m3 por caja)$/,
  dimensions: /^(ctn size|carton size|box size|medidas caja|dimensiones caja)(?: cm| mm| m)?$/,
  length: /^(length|largo)(?: cm| mm| m)?$/,
  width: /^(width|ancho)(?: cm| mm| m)?$/,
  height: /^(height|alto)(?: cm| mm| m)?$/,
};

function normalized(value: unknown) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function numeric(value: unknown, label: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = String(value).trim();
  // Spreadsheet numeric cells are authoritative. Ambiguous formatted text is not guessed.
  if (/^-?\d+(?:[.,]\d+)?$/.test(text) && !/^\d{1,3}[.,]\d{3}$/.test(text)) return Number(text.replace(",", "."));
  throw new Error(`${label}: valor numerico ambiguo o invalido. Guarda esa celda como numero en Excel.`);
}

function columnsFor(row: unknown[]): Columns | null {
  const columns: Columns = {};
  for (let index = 0; index < row.length; index += 1) {
    const value = normalized(row[index]);
    for (const [field, pattern] of Object.entries(aliases) as Array<[Field, RegExp]>) {
      if (!pattern.test(value)) continue;
      if (columns[field] !== undefined) throw new Error(`Encabezado repetido o ambiguo: ${value}.`);
      columns[field] = index;
    }
  }
  if (columns.quantity === undefined || (columns.unit_price === undefined && columns.cbm_total === undefined && columns.total_price === undefined)) return null;
  // Supplier quotes sometimes leave the description header empty in column A.
  if (columns.name === undefined && columns.quantity > 0 && !normalized(row[0]) && columns.sku !== 0) columns.name = 0;
  return columns.name === undefined ? null : columns;
}

function recoverUnitPriceColumn(sheet: SpreadsheetSheet, headerIndex: number, columns: Columns): string | null {
  if (columns.unit_price !== undefined || columns.total_price === undefined) return null;
  const header = sheet.rows[headerIndex];
  const products = sheet.rows.slice(headerIndex + 1).filter((row) => {
    const name = String(row[columns.name!] ?? "").trim();
    return name && !/^(grand total|total(?: general)?|totales)$/i.test(name) && !columnsFor(row);
  });
  if (products.length < 2) return null;
  const used = new Set(Object.values(columns));
  const candidates: number[] = [];
  // A damaged/blank header can be recovered only from one existing numeric column,
  // reconciled against every product's explicit quantity and amount. Never create prices.
  for (let index = 0; index < header.length; index += 1) {
    if (used.has(index) || (header[index] !== null && header[index] !== undefined && header[index] !== "" && typeof header[index] !== "number")) continue;
    const prices = new Set<number>();
    const matches = products.every((row) => {
      const quantity = row[columns.quantity!], total = row[columns.total_price!], price = row[index];
      if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0
        || typeof total !== "number" || !Number.isFinite(total) || total < 0
        || typeof price !== "number" || !Number.isFinite(price) || price < 0) return false;
      prices.add(price);
      return Math.abs(quantity * price - total) <= 0.011;
    });
    if (matches && prices.size > 1) candidates.push(index);
  }
  if (candidates.length !== 1) return null;
  columns.unit_price = candidates[0];
  const column = (candidates[0] >= 26 ? String.fromCharCode(64 + Math.floor(candidates[0] / 26)) : "") + String.fromCharCode(65 + candidates[0] % 26);
  return `${sheet.name}: precio unitario reconocido en columna ${column} por coincidencia de cantidad x precio = importe en las ${products.length} filas. Encabezado ausente o no textual; revisar antes de importar.`;
}

function dimensions(row: unknown[], header: unknown[], columns: Columns, boxes: number | null, cbm: number | null, label: string) {
  const grouped = columns.dimensions;
  const indexes = grouped === undefined ? [columns.length, columns.width, columns.height] : [grouped, grouped + 1, grouped + 2];
  if (indexes.some((index) => index === undefined)) return null;
  const values = indexes.map((index) => numeric(row[index!], label));
  if (values.some((value) => value === null || value <= 0)) return null;
  const units = indexes.map((index) => /\b(mm|cm|m)$/.exec(normalized(header[index!]))?.[1] || null);
  const unit = grouped === undefined ? (units.every((value) => value && value === units[0]) ? units[0] : null) : units[0];
  let factor = unit === "cm" ? 1 : unit === "mm" ? 0.1 : unit === "m" ? 100 : null;
  let inferred = false;
  if (factor === null && boxes !== null && boxes > 0 && cbm !== null && cbm > 0) {
    const product = (values as number[]).reduce((a, b) => a * b, boxes);
    const matches = [0.1, 1, 100].filter((candidate) => Math.abs(product * candidate ** 3 / 1e6 - cbm) <= 0.000001);
    if (matches.length === 1) { factor = matches[0]; inferred = true; }
  }
  if (factor === null) return null;
  return { values: (values as number[]).map((value) => value * factor!), inferred };
}

function sumComplete(lines: JsonRecord[], key: string) {
  return lines.every((line) => typeof line[key] === "number")
    ? Number(lines.reduce((sum, line) => sum + Number(line[key]), 0).toFixed(9)) : null;
}

export function parseSpreadsheetTables(sheets: SpreadsheetSheet[], documentType: string): JsonRecord {
  if (!["proforma", "purchase_order", "commercial_invoice", "packing_list"].includes(documentType)) {
    throw new Error("Clasifica la tabla de productos como Proforma, Orden de compra, Commercial invoice o Packing list.");
  }
  if (!sheets.length || sheets.length > 20) throw new Error("El libro debe contener entre 1 y 20 hojas.");
  const lines: JsonRecord[] = [];
  const warnings: string[] = [];
  const currencies = new Set<string>();
  const incoterms = new Set<string>();
  const origins = new Set<string>();
  const recognizedSheets: string[] = [];
  for (const sheet of sheets) {
    if (sheet.rows.length > MAX_SPREADSHEET_ROWS || sheet.rows.some((row) => row.length > MAX_SPREADSHEET_COLUMNS)) {
      throw new Error(`La hoja ${sheet.name} supera el limite de lectura completa (550 filas y 60 columnas). Divide el documento.`);
    }
    let headerIndex = -1;
    let columns: Columns | null = null;
    for (let i = 0; i < Math.min(sheet.rows.length, 50); i += 1) {
      columns = columnsFor(sheet.rows[i]);
      if (columns) { headerIndex = i; break; }
    }
    if (!columns) {
      if (sheet.rows.some((row) => row.some((cell) => typeof cell === "string" && /[a-z]/i.test(cell)) && row.filter((cell) => typeof cell === "number").length >= 2)) {
        throw new Error(`La hoja ${sheet.name} contiene datos sin encabezados reconocibles. No se importo parcialmente.`);
      }
      continue;
    }
    const priceRecovery = documentType === "packing_list" ? null : recoverUnitPriceColumn(sheet, headerIndex, columns);
    if (priceRecovery) warnings.push(priceRecovery);
    if (documentType !== "packing_list" && columns.unit_price === undefined) throw new Error(`La hoja ${sheet.name} no identifica una columna unica de precio unitario. Usa un encabezado Precio unitario y valores numericos; no se importo parcialmente.`);
    recognizedSheets.push(sheet.name);
    const header = sheet.rows[headerIndex];
    const context = sheet.rows.slice(0, headerIndex + 1).flat().map(String).join(" ");
    for (const match of context.matchAll(/\b(USD|CLP|EUR|CNY|US\$)\b/gi)) currencies.add(match[1].toUpperCase().replace("US$", "USD"));
    for (const match of context.matchAll(/\b(FOB|EXW|CIF)\b/gi)) incoterms.add(match[1].toUpperCase());
    const origin = /\bFOB\s+([A-Z][A-Z ]+?)(?=\s+FOB|\s+TOTAL|$)/i.exec(context)?.[1]?.trim();
    if (origin && !/^(TOTAL|USD|CLP|EUR|PRICE)$/i.test(origin)) origins.add(origin);
    const sheetLines: JsonRecord[] = [];
    const totals: Array<{ values: unknown[]; label: string }> = [];
    for (let rowIndex = headerIndex + 1; rowIndex < sheet.rows.length; rowIndex += 1) {
      const row = sheet.rows[rowIndex];
      if (row.every((cell) => cell === null || cell === undefined || cell === "")) continue;
      if (columnsFor(row)) continue;
      const label = `${sheet.name}, fila ${rowIndex + 1}`;
      const name = String(row[columns.name!] ?? "").trim();
      const get = (field: Field) => columns![field] === undefined ? null : numeric(row[columns![field]!], `${label} (${field})`);
      if (/^(grand total|total(?: general)?|totales)$/i.test(name)
        || (!name && get("quantity") === null && get("unit_price") === null && (get("total_price") !== null || get("cbm_total") !== null))) {
        totals.push({ values: row, label });
        continue;
      }
      if (!name) throw new Error(`${label}: hay datos sin nombre de producto. No se omite la fila.`);
      const quantity = get("quantity");
      if (quantity === null || quantity <= 0) throw new Error(`${label}: falta una cantidad positiva.`);
      const unitPrice = get("unit_price");
      if (documentType !== "packing_list" && (unitPrice === null || unitPrice < 0)) throw new Error(`${label}: precio unitario ausente o invalido.`);
      const rowWarnings: string[] = priceRecovery ? [priceRecovery] : [];
      const total = get("total_price") ?? (unitPrice === null ? null : Number((quantity * unitPrice).toFixed(6)));
      if (total !== null && unitPrice !== null && Math.abs(quantity * unitPrice - total) > 0.011) throw new Error(`${label}: el importe no coincide con cantidad por precio.`);
      const boxes = get("box_count");
      if (boxes !== null && boxes <= 0) throw new Error(`${label}: cajas invalidas.`);
      if (boxes !== null && !Number.isInteger(boxes)) rowWarnings.push("Cajas fraccionarias informadas: volumen de cotizacion, embalaje definitivo pendiente.");
      const perBox = get("quantity_per_box");
      if (perBox !== null && perBox <= 0) throw new Error(`${label}: unidades por caja invalidas.`);
      if (boxes !== null && perBox !== null && Math.abs(boxes * perBox - quantity) > 0.000001) throw new Error(`${label}: las cajas y unidades por caja no concilian con la cantidad.`);
      const statedCbm = get("cbm_total");
      const statedCbmBox = get("cbm_per_box");
      const size = dimensions(row, header, columns, boxes, statedCbm, label);
      const calculatedBox = size ? size.values.reduce((a, b) => a * b, 1) / 1e6 : null;
      const calculatedTotal = boxes === null ? null : (statedCbmBox ?? calculatedBox) === null ? null : boxes * (statedCbmBox ?? calculatedBox)!;
      const cbm = statedCbm ?? (calculatedTotal === null ? null : Number(calculatedTotal.toFixed(9)));
      if (cbm !== null && cbm <= 0) throw new Error(`${label}: volumen invalido.`);
      if (statedCbm !== null && calculatedTotal !== null && Math.abs(statedCbm - calculatedTotal) > Math.max(0.000001, statedCbm * 0.0001)) throw new Error(`${label}: el CBM no coincide con el embalaje.`);
      if (size?.inferred) rowWarnings.push("Unidad de medidas de caja deducida por coincidencia exacta con TOTAL CBM.");
      if (!size && (columns.dimensions !== undefined || columns.length !== undefined)) rowWarnings.push("Medidas de caja sin unidad verificable; se conserva solo el CBM informado, si existe.");
      if (cbm === null) rowWarnings.push("Sin CBM verificable; no se sustituye por cero.");
      let gross = get("gross_weight_kg");
      const boxWeight = get("box_weight");
      if (gross === 0 && boxWeight === null) gross = null;
      if (gross === null && boxWeight !== null && boxes !== null) gross = boxWeight * boxes;
      if (gross === null) rowWarnings.push("Peso bruto no informado; total de peso incompleto.");
      if ((gross !== null && gross < 0) || (boxWeight !== null && boxWeight < 0)) throw new Error(`${label}: peso invalido.`);
      const net = get("net_weight_kg");
      if (net !== null && net < 0) throw new Error(`${label}: peso neto invalido.`);
      const sku = columns.sku === undefined ? null : String(row[columns.sku] ?? "").trim() || null;
      const rowCurrency = columns.currency === undefined ? null : String(row[columns.currency] ?? "").trim().toUpperCase() || null;
      if (rowCurrency && !/^[A-Z]{3}$/.test(rowCurrency)) throw new Error(`${label}: moneda no identificable.`);
      if (rowCurrency) currencies.add(rowCurrency);
      sheetLines.push({
        source_index: lines.length + sheetLines.length + 1, source_page: null, source_row_label: `${sheet.name}!${rowIndex + 1}`,
        product_name: name, description: name, description_original: name, supplier_sku: sku, sku,
        quantity, unit_price: unitPrice, total_price: total, quantity_per_box: perBox, box_count: boxes,
        cbm_total: cbm, cbm_per_box: statedCbmBox ?? calculatedBox, gross_weight_kg: gross, net_weight_kg: net,
        box_length_cm: size?.values[0] ?? null, box_width_cm: size?.values[1] ?? null, box_height_cm: size?.values[2] ?? null,
        warnings: rowWarnings, confidence: 1,
      });
      if (lines.length + sheetLines.length > 500) throw new Error("El archivo supera 500 productos. No se importo parcialmente.");
    }
    if (!sheetLines.length) throw new Error(`La hoja ${sheet.name} tiene encabezados pero no productos.`);
    for (const totalRow of totals) {
      for (const field of ["quantity", "total_price", "box_count", "cbm_total", "gross_weight_kg", "net_weight_kg"] as const) {
        if (columns[field] === undefined) continue;
        const stated = numeric(totalRow.values[columns[field]!], totalRow.label);
        const calculated = sumComplete(sheetLines, field);
        if (stated !== null && calculated !== null && Math.abs(stated - calculated) > (field === "total_price" ? 0.011 : 0.00001)) throw new Error(`${totalRow.label}: el total ${field} no coincide con las filas. No se importo parcialmente.`);
        if (stated !== null && calculated === null) warnings.push(`${sheet.name}: el total informado ${field} (${stated}) es incompleto porque faltan datos por producto.`);
      }
    }
    lines.push(...sheetLines);
  }
  if (!lines.length) throw new Error("No se reconocio una tabla de productos con descripcion, cantidad y precio o CBM. El original sigue guardado.");
  if (currencies.size > 1 || incoterms.size > 1) throw new Error("El libro contiene monedas o bases comerciales distintas. Revisa las hojas antes de importar.");
  const currency = [...currencies][0] || null;
  if (!currency) warnings.push("Moneda no indicada en el Excel; confirmar la moneda de la operacion antes de importar.");
  const missingWeight = lines.filter((line) => line.gross_weight_kg === null).length;
  if (missingWeight) warnings.push(`${missingWeight} productos sin peso bruto. No hay un peso total completo.`);
  return {
    pdf_skill_version: SPREADSHEET_EXTRACTION_VERSION,
    general: { currency, incoterm: [...incoterms][0] || null, origin_port: origins.size === 1 ? [...origins][0] : null,
      observations: `Lectura directa de celdas: ${recognizedSheets.join(", ")}. Totales contrastados con las filas.`, confidence: 1 },
    lines: lines.map((line) => ({ ...line, currency })),
    document_totals: { subtotal: sumComplete(lines, "total_price"), total: sumComplete(lines, "total_price"),
      cbm_total: sumComplete(lines, "cbm_total"), gross_weight_kg: sumComplete(lines, "gross_weight_kg"),
      net_weight_kg: sumComplete(lines, "net_weight_kg"), boxes: sumComplete(lines, "box_count"), line_count: lines.length },
    warnings,
  };
}
