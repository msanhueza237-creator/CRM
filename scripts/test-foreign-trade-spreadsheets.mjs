import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as XLSX from "xlsx";
import { parseSpreadsheetTables } from "../supabase/functions/foreign-trade-documents/spreadsheet-extraction.ts";
import { prepareExtraction } from "../supabase/functions/foreign-trade-documents/extraction-logic.ts";
import { canAnalyzeSpreadsheetQuotation, documentTypes, inferDocumentType } from "../src/modules/foreign-trade/foreignTradeDocumentClassification.ts";

const readerUrl = new URL("../supabase/functions/foreign-trade-documents/spreadsheet-reader.ts", import.meta.url);
const readerSource = (await readFile(readerUrl, "utf8"))
  .replace('"npm:xlsx@0.18.5"', JSON.stringify(import.meta.resolve("xlsx")))
  .replace('"./spreadsheet-extraction.ts"', JSON.stringify(new URL("../supabase/functions/foreign-trade-documents/spreadsheet-extraction.ts", import.meta.url).href));
const compiled = ts.transpileModule(readerSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { readProductSpreadsheet, isProductSpreadsheet } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
const compilerOptions = { noEmit: true, strict: true, skipLibCheck: true, allowImportingTsExtensions: true,
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
const host = ts.createCompilerHost(compilerOptions);
host.resolveModuleNames = (names, containingFile) => names.map((name) => ts.resolveModuleName(
  name === "npm:xlsx@0.18.5" ? "xlsx" : name, containingFile, compilerOptions, host,
).resolvedModule);
const program = ts.createProgram([fileURLToPath(readerUrl)], compilerOptions, host);
assert.deepEqual(ts.getPreEmitDiagnostics(program).map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")), [], "spreadsheet backend typecheck");

const header = [null, "Quantity", null, "FOB NINGBO", "FOB TOTAL", "TOTAL CTNS", "TOTAL G.W.", "TOTAL CBM", "PCS.CTN", "W/CTN", "CTN SIZE", null, null];
const product = ["DIFUSOR PRUEBA 20x20", 100, "pc", 5, 500, 25, 100, 1, 4, 4, 40, 50, 20];
const footer = [null, null, null, null, 500, 25, 100, 1];
const parse = (rows, name = "Sheet1", type = "proforma") => parseSpreadsheetTables([{ name, rows }], type);
const first = parse([header, product, [], footer]);
assert.equal(first.lines.length, 1);
assert.equal(first.lines[0].product_name, product[0]);
assert.equal(first.lines[0].source_row_label, "Sheet1!2");
assert.equal(first.lines[0].box_length_cm, 40);
assert.equal(first.lines[0].cbm_total, 1);
assert.equal(first.general.incoterm, "FOB");
assert.equal(first.general.currency, null, "a port or dollar sign is not proof of USD");
assert.equal(first.general.origin_port, "NINGBO");
assert.equal(first.document_totals.total, 500);
assert.equal(prepareExtraction(first).extraction.lines[0].cbm_per_unit, 0.01);
assert.match(first.warnings.join(" "), /Moneda no indicada/);

const fractional = [...product]; fractional[1] = 102; fractional[4] = 510; fractional[5] = 25.5; fractional[6] = 0; fractional[7] = 1.02; fractional[9] = null;
const partial = parse([header, fractional]);
assert.equal(partial.lines[0].box_count, 25.5);
assert.equal(partial.lines[0].gross_weight_kg, null);
assert.equal(partial.document_totals.gross_weight_kg, null);
assert.match(partial.lines[0].warnings.join(" "), /fraccionarias/);

const unknown = [...product]; unknown[7] = null;
assert.equal(parse([header, unknown]).lines[0].cbm_total, null, "dimensions with no unit or independent CBM must not be assumed cm");
const explicit = [...header]; explicit[10] = "CTN SIZE cm";
assert.equal(parse([explicit, unknown]).lines[0].cbm_total, 1);
const mm = [...header]; mm[10] = "CTN SIZE mm";
const mmProduct = [...unknown]; mmProduct.splice(10, 3, 400, 500, 200);
assert.equal(parse([mm, mmProduct]).lines[0].cbm_total, 1);

for (const [column, badValue, expected] of [[1, 0, /cantidad positiva/], [3, null, /precio unitario/], [4, 501, /importe no coincide/], [7, 2, /CBM no coincide/], [8, 5, /no concilian/], [3, "1,234", /ambiguo/], [0, null, /sin nombre/]]) {
  const bad = [...product]; bad[column] = badValue;
  assert.throws(() => parse([column === 7 ? explicit : header, bad]), expected);
}
const wrongTotal = [...footer]; wrongTotal[4] = 999;
assert.throws(() => parse([header, product, wrongTotal]), /total total_price/);
assert.throws(() => parse([[...header, "Quantity"], product]), /repetido/);
assert.throws(() => parse([header, ...Array.from({ length: 501 }, () => product)]), /500 productos/);
assert.throws(() => parseSpreadsheetTables([{ name: "A", rows: [header, product] }, { name: "B", rows: [["Producto", 1, 2]] }], "proforma"), /sin encabezados/);
assert.equal(parse([header, product, header, product]).lines.length, 2, "repeated headers are not products; repeated real products are retained");
assert.throws(() => parse([header, product], "Sheet1", "other"), /Clasifica/);
assert.throws(() => parse([header]), /no productos/);
assert.equal(isProductSpreadsheet("application/pdf", "proforma"), false);
assert.equal(isProductSpreadsheet("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "other"), false);
assert.equal(isProductSpreadsheet("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "proforma"), true);

const spanish = [["Descripcion", "Cantidad", "Precio unitario USD", "Importe", "Cajas", "CBM total"], ["Producto A", 20, 3, 60, 2, 0.4]];
assert.equal(parse(spanish).general.currency, "USD");
assert.equal(parse(spanish).lines[0].cbm_total, 0.4);
assert.throws(() => parse([[...spanish[0], "Currency"], [...spanish[1], "EUR"]]), /monedas/);
const packing = [["Description", "Quantity", "TOTAL CTNS", "TOTAL CBM"], ["Part", 2, 1, 0.1]];
assert.equal(parse(packing, "Packing", "packing_list").lines[0].unit_price, null);

const damagedHeader = ["Description", "QTY", 46366, "FOB TOTAL", "CBM"];
const quotedRows = [["Diffuser A", 100, 4.13, 413, 0.6912], ["Grille B", 150, 5.25, 787.5, 1.3122]];
for (const missingHeader of [null, "", 46366]) {
  const recovered = parse([[...damagedHeader.slice(0, 2), missingHeader, ...damagedHeader.slice(3)], ...quotedRows]);
  assert.equal(recovered.lines[0].unit_price, 4.13);
  assert.equal(recovered.lines[1].unit_price, 5.25);
  assert.match(recovered.warnings.join(" "), /columna C.*2 filas/);
  assert.match(recovered.lines[0].warnings.join(" "), /Encabezado ausente/);
  assert.equal(recovered.document_totals.total, 1200.5);
}
assert.throws(() => parse([damagedHeader, quotedRows[0]]), /columna unica/, "one row is not sufficient evidence");
assert.throws(() => parse([damagedHeader, quotedRows[0], ["Mismatch",150,5.25,800,1]]), /columna unica/);
assert.throws(() => parse([[...damagedHeader,null], ...quotedRows.map(row=>[...row,row[2]])]), /columna unica/, "two matching columns are ambiguous");
assert.throws(() => parse([damagedHeader, quotedRows[0], ["Same price",200,4.13,826,1]]), /columna unica/, "constant values are insufficient");
assert.throws(() => parse([["Description","QTY","Unknown cost","FOB TOTAL","CBM"],...quotedRows]), /columna unica/, "a labeled but unknown cost must not be silently reinterpreted");
assert.throws(() => parse([damagedHeader,...quotedRows,["TOTAL",999,null,1200.5,2.0034]]), /total quantity/);
assert.equal(parse([["Description","Q'ty","Unit Price (USD/PCS)","Amount USD"],["Part",2,3.5,7]]).lines[0].unit_price,3.5);

assert.equal(documentTypes.find(type=>type.value==="proforma").label,"Cotización / Proforma");
for (const extension of ["xlsx","XLS","csv"]) {
  assert.equal(inferDocumentType(`pedido acondipart.${extension}`,"other"),"proforma");
  assert.equal(inferDocumentType(`Cotización producto.${extension}`,"other"),"proforma");
  assert.equal(canAnalyzeSpreadsheetQuotation({original_file_name:`archivo.${extension}`,document_type:"other",parse_status:"uploaded"}),true);
}
for (const status of ["queued","extracting","confirmed"]) assert.equal(canAnalyzeSpreadsheetQuotation({original_file_name:"archivo.xlsx",document_type:"other",parse_status:status}),false);
assert.equal(canAnalyzeSpreadsheetQuotation({original_file_name:"archivo.pdf",document_type:"other",parse_status:"uploaded"}),false);
assert.equal(inferDocumentType("rendicion pedido.xlsx","other"),"agency_settlement");
assert.equal(inferDocumentType("cotizacion flete.xlsx","other"),"freight_quote");
assert.equal(inferDocumentType("pedido packing list.xlsx","other"),"packing_list");
assert.equal(inferDocumentType("pedido cliente.xlsx","commercial_invoice"),"commercial_invoice");
assert.equal(inferDocumentType("respaldo.xlsx","other"),"other");

function book(rows, type = "xlsx", mutate) {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  mutate?.(sheet);
  XLSX.utils.book_append_sheet(workbook, sheet, "Datos");
  return XLSX.write(workbook, { type: "buffer", bookType: type });
}
for (const type of ["xlsx", "xls", "csv"]) assert.equal(readProductSpreadsheet(book([header, product, footer], type), "proforma").lines.length, 1);
assert.throws(() => readProductSpreadsheet(book([header, product], "xlsx", (sheet) => { sheet.E2 = { t: "n", f: "B2*D2" }; }), "proforma"), /formula sin resultado/);
assert.throws(() => readProductSpreadsheet(book([header, product], "xlsx", (sheet) => { sheet.E2 = { t: "e", v: 7 }; }), "proforma"), /formula sin resultado/);
assert.throws(() => readProductSpreadsheet(book([header, product], "xlsx", (sheet) => { sheet["!ref"] = "A1:Z1000"; }), "proforma"), /550 filas/);
assert.throws(() => readProductSpreadsheet(new Uint8Array(8 * 1024 * 1024 + 1), "proforma"), /8 MB/);

const functionSource = await readFile(new URL("../supabase/functions/foreign-trade-documents/index.ts", import.meta.url), "utf8");
assert.match(functionSource, /const openAiResult = spreadsheetResult \|\|/);
assert.match(functionSource, /profile.role !== "administrador"/);
assert.match(functionSource, /"review_required",\s*prepared.extraction/);
const ui = await readFile(new URL("../src/modules/foreign-trade/ForeignTradeDocumentsPanel.tsx", import.meta.url), "utf8");
assert.match(ui, /Solo respaldo: clasificacion Otro/);
assert.match(ui, /humanizeDocumentError\(new Error\(document.extraction_error\)\)/);
assert.match(ui, /Analizar cotización/);
assert.match(ui, /await updateForeignTradeDocumentType\(document.id, nextType\);[\s\S]*?if \(analyzeQuotation\) \{\s*await retry/);

const originalFiles = process.env.FOREIGN_TRADE_TEST_FILES ? JSON.parse(process.env.FOREIGN_TRADE_TEST_FILES) : process.env.FOREIGN_TRADE_TEST_FILE ? [process.env.FOREIGN_TRADE_TEST_FILE] : [];
for (const originalFile of originalFiles) {
  const bytes = await readFile(originalFile);
  const result = readProductSpreadsheet(bytes, "proforma");
  const prepared = prepareExtraction(result);
  const sourceBook = XLSX.read(bytes, { type: "buffer" });
  const sourceRows = XLSX.utils.sheet_to_json(sourceBook.Sheets[sourceBook.SheetNames[0]], { header: 1, raw: true });
  const products = sourceRows.filter((row) => typeof row[0] === "string" && typeof row[1] === "number");
  assert.equal(result.lines.length, products.length);
  for (let index = 0; index < products.length; index += 1) {
    const row = products[index], line = result.lines[index];
    for (const [field, column] of [["product_name", 0], ["quantity", 1], ["unit_price", 3], ["total_price", 4], ["box_count", 5], ["cbm_total", 7], ["quantity_per_box", 8], ["box_length_cm", 10], ["box_width_cm", 11], ["box_height_cm", 12]]) assert.equal(line[field], row[column]);
  }
  const sum = (column) => Number(products.reduce((total, row) => total + row[column], 0).toFixed(9));
  assert.equal(result.document_totals.total, sum(4));
  assert.equal(result.document_totals.cbm_total, sum(7));
  const completeWeight = products.every(row=>typeof row[6]==="number" && row[6]>0);
  assert.equal(result.document_totals.gross_weight_kg, completeWeight ? sum(6) : null);
  assert.equal(prepared.extraction.lines.length, products.length);
  assert.equal(prepared.warnings.some((warning) => /mismatch|incomplete_line/.test(warning.code)), false);
  console.log(JSON.stringify({ originalVerified: true, products: products.length, quantity: sum(1), fob: sum(4), cbm: sum(7), missingWeight: result.lines.filter((line) => line.gross_weight_kg === null).length }));
}
console.log("Foreign trade spreadsheet regression checks passed.");
