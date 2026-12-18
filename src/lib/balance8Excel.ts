import ExcelJS, { type Cell, type Row } from "exceljs";
import { groups, headings, type Balance } from "./balance8.ts";

const dark = "FF173843", teal = "FF00635C", white = "FFFFFFFF";
function band(row: Row, fill: string, color: string) {
  row.height = 21;
  row.eachCell({ includeEmpty: true }, cell => {
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: color } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
  });
}

export function balanceWorkbook(b: Balance) {
  const book = new ExcelJS.Workbook();
  book.creator = "Climactiva CRM";
  book.calcProperties.fullCalcOnLoad = true;
  const sheet = book.addWorksheet("Balance", {
    views: [{ state: "frozen", ySplit: 6, xSplit: 2, showGridLines: false }],
    pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1,
      fitToHeight: b.rows.length <= 35 ? 1 : 0, printTitlesRow: "1:6" },
  });
  const fmt = "#,##0." + "0".repeat(b.digits);
  const number = fmt + ";(" + fmt + ');"-"';
  sheet.columns = [13,48,23,23,21,21,21,21,21,21].map((width,i) => ({
    width, style: { font: { name: "Arial", size: 10 }, numFmt: i<2 ? "@" : number,
      alignment: { vertical: "middle", horizontal: i<2 ? "left" : "right" } },
  }));
  const lines = ["Balance general de ocho columnas", b.company + "     RUT " + b.rut,
    b.period + "     /     Provisorio en pesos chilenos (CLP)" + (b.tax?.declared ? "     /     " + b.tax.declared.caption : ""),
    "Fuente: CRM Climactiva. El pasivo incluye el patrimonio. Las cifras en azul corresponden a débitos y créditos del informe original."];
  lines.forEach((text,i) => {
    sheet.mergeCells(i+1,1,i+1,10);
    const cell = sheet.getCell(i+1,1);
    cell.value = text;
    cell.font = { name: "Arial", bold: i<2, size: i ? 10 : 16, color: {argb: i ? dark : teal} };
    sheet.getRow(i+1).height = i ? 19 : 28;
  });
  groups.forEach((name,i) => {
    sheet.mergeCells(5,1+2*i,5,2+2*i);
    sheet.getCell(5,1+2*i).value = name;
  });
  band(sheet.getRow(5),dark,white);
  band(sheet.addRow(headings),"FFE1EAED",dark);
  for (const n of [5,6]) sheet.getRow(n).alignment = { horizontal: "center", vertical: "middle" };
  function formula(cell: Cell, expression: string, result: number | string) {
    cell.value = { formula: expression, result };
  }

  b.rows.forEach(({code,name,values,result},i) => {
    const row = sheet.addRow([code,name,b.amount(values[0]),b.amount(values[1])]);
    const n = row.number;
    row.height = Math.max(17,15*Math.ceil(name.length/40));
    row.getCell(2).alignment = { wrapText: true, vertical: "middle" };
    for (const j of [3,4]) row.getCell(j).font = { name: "Arial", size: 10, color: { argb: "FF15469B" } };
    const calc = [
      'IF(COUNT(C'+n+':D'+n+')=2,MAX(0,ROUND(C'+n+'-D'+n+',4)),"")',
      'IF(COUNT(C'+n+':D'+n+')=2,MAX(0,ROUND(D'+n+'-C'+n+',4)),"")',
      ...(result ? ["0","0","E"+n,"F"+n] : ["E"+n,"F"+n,"0","0"]),
    ];
    calc.forEach((expr,j) => formula(row.getCell(5+j),expr,b.amount(values[j+2])));
    if (i % 2) row.eachCell(cell => { cell.fill = { type:"pattern",pattern:"solid",fgColor:{argb:"FFF2F6F7"} }; });
  });
  const end = b.rows.length + 6, sub = end+1, res = end+2, total = end+3;
  const complete = `COUNT(C7:D${end})=${b.rows.length*2}`;
  const columns = Array.from("CDEFGHIJ");
  b.footer.forEach(({name,values},i) => {
    const row = sheet.addRow([name,...Array(9).fill(null)]);
    const n = row.number;
    sheet.mergeCells(n,1,n,2);
    if (i===1) formula(row.getCell(1),`IF(${complete},IF(J${sub}>I${sub},"Utilidad del período",IF(J${sub}<I${sub},"Pérdida del período","Sin utilidad ni pérdida")),"Faltan importes")`,name);
    if (i===2) formula(row.getCell(1),`IF(AND(${complete},C${total}=D${total},E${total}=F${total},G${total}=H${total},I${total}=J${total}),"Sumas iguales","Revisar cuadratura")`,name);
    columns.forEach((col,j) => {
      if (i===1 && j<4) return;
      const adjustment = [`MAX(0,ROUND(I${sub}-J${sub},4))`,`MAX(0,ROUND(J${sub}-I${sub},4))`,"H"+res,"G"+res];
      const expr = i===1 ? adjustment[j-4] : i===0 ? `ROUND(SUM(${col}7:${col}${end}),4)` : `ROUND(SUM(${col}${sub}:${col}${res}),4)`;
      formula(row.getCell(j+3),expr,b.amount(values[j]));
    });
    band(row,["FFE1EAED","FFE1EFEB",dark][i],[dark,teal,white][i]);
  });
  sheet.addConditionalFormatting({ ref: "A"+total, rules: [{ type:"expression",priority:1,
    formulae: ['A'+total+'="Revisar cuadratura"'], style:{ fill:{type:"pattern",pattern:"solid",bgColor:{argb:"FFA12D26"}} } }] });
  const check = sheet.addRow(["Diferencias de cuadratura"]);
  sheet.mergeCells(check.number,1,check.number,2);
  for (const j of [0,2,4,6]) {
    const cell = check.getCell(j+4);
    formula(cell,`ROUND(${columns[j]}${total}-${columns[j+1]}${total},4)`,0);
    cell.numFmt = number;
  }
  // Este anexo conserva la consulta original, aunque después se edite la hoja Balance.
  const notes = book.addWorksheet("Notas al emitir", {
    views: [{ showGridLines: false }],
    pageSetup: { paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  notes.columns = [{width: 36}, {width: 70}];
  function section(title: string) {
    const row = notes.addRow([title]);
    notes.mergeCells(row.number, 1, row.number, 2);
    band(row, dark, white);
  }
  function detail(label: string, value: string | number) {
    const row = notes.addRow([label,value]);
    row.height = typeof value === "string" ? 18 * Math.ceil(value.length / 56) + 8 : 21;
    row.getCell(1).font = { bold: true, color: {argb:teal} };
    row.getCell(1).alignment = { vertical: "middle", wrapText: true };
    row.getCell(2).alignment = { vertical: "middle", wrapText: true };
    if (typeof value === "number") row.getCell(2).numFmt = number;
  }
  section("Balance provisorio en pesos chilenos. Cifras al emitir el informe.");
  detail("Empresa", b.company + "   RUT " + b.rut);
  detail("Período", b.period);
  section("Determinación del resultado");
  for (const [label,value] of b.income) detail(label, b.amount(value));
  section("Bancos y medios de pago en pesos");
  for (const [label,value] of b.treasury) detail(label, b.amount(value));
  detail("Alcance del control", b.bankNote);
  if (b.notes.length) section("Partidas por revisar");
  for (const note of b.notes) detail(note.title, note.body);
  if(b.tax){
    const tax=book.addWorksheet("IVA y F29",{
      views:[{state:"frozen",ySplit:3,xSplit:1,showGridLines:false}],
      pageSetup:{orientation:"landscape",paperSize:9,fitToPage:true,fitToWidth:1,fitToHeight:0,printTitlesRow:"1:3"},
    });
    tax.columns=b.tax.headings.map((_,i)=>({width:i===0?14:i===11?22:18}));
    function paragraph(s:string) {
      const r=tax.addRow([s]);
      tax.mergeCells(r.number,1,r.number,12);
      r.getCell(1).alignment={wrapText:true,vertical:"middle"};
      r.height=15*Math.ceil(s.length/145)+10;
    }
    paragraph(b.company+" · "+b.rut+" · Conciliación tributaria en pesos · Provisorio");
    paragraph(b.period+" · Sin información: s/i");
    band(tax.addRow(b.tax.headings),dark,white);
    for(const values of b.tax.rows){
      const r=tax.addRow(values.map(v=>v??"s/i"));
      r.height=20;
      r.eachCell(c=>{if(typeof c.value==="number") c.numFmt="#,##0.00##;(#,##0.00##);0";});
    }
    for(const note of b.tax.notes)paragraph(note.title+": "+note.body);
    for(const line of b.tax.lines)paragraph(line);
  }
  return book;
}
