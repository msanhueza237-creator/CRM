import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { prepareBalance } from "../src/lib/balance8.ts";
import { balancePdf } from "../src/lib/balance8Pdf.ts";
import { balanceWorkbook } from "../src/lib/balance8Excel.ts";
import { declaredVat, vatAnnex } from "../src/lib/monthlyVat.ts";

const data = {
  entity: { legal_name: "Empresa de prueba", tax_id: "1-9" },
  accounts: [
    { code: "CA", classification: "inventory", account_type: "asset" },
    { code: "VT", classification: "net_sales", account_type: "income" },
    { code: "CV", classification: "cost_of_sales", account_type: "cost" },
  ],
};

function fixture(sales, cost) {
  const net = sales - cost;
  const debit = Math.max(0, net), credit = Math.max(0, -net);
  const row = (code, name, d, h, a, p, l, g) => ({
    code, account_name: name, debits: d, credits: h, debit_balance: a + l,
    credit_balance: p + g, assets: a, liabilities: p, losses: l, gains: g,
  });
  const total = row("TOTAL","Totales",sales+cost,sales+cost,debit,credit,cost,sales);
  return {
    kind:"balance8",
    rows:[row("CA","Inventarios",sales,cost,debit,credit,0,0),
      row("VT","Ventas netas",0,sales,0,0,0,sales),
      row("CV","Costo de ventas",cost,0,0,0,cost,0),total],
    summary: { totals:{...total}, netResult:net, balanced:true,
      bankReality:{ basis:"verified_control", asOf:"2025-04-01", availableClp:100,ledgerClp:90,varianceClp:10,
        accounts:[{verifiedAt:"2025-04-01",basis:"verified",currency:"CLP"}] } },
  };
}
const build = report => prepareBalance(report,data,"2025-01-01","2025-04-30");
test("F29: último mes completo, sin sumar saldos ni alterar la cuadratura", async () => {
  const from = "2025-01-01", to = "2025-04-18";
  const month = (month, remaining, status) => ({
    month, status, form: {remaining,carry:0,credits:remaining+100,debit:100,vat:0,payable:0,imports:0},
    bookCredit:100,bookDebit:100,dins:[],
  });
  const months = [month("2025-03",125000,"draft"),month("2025-01",10000,"posted"),
    month("2025-04",300000,"posted"),{month:"2025-02",form:null}];
  const b = build(fixture(450,200));
  const totals = structuredClone(b.footer);
  b.tax = vatAnnex(months,from,to,[]);
  assert.match(b.tax.declared.caption,/2025-03: \$125\.000 · 1 cierre pendiente/);
  assert.equal(b.tax.rows.length,3);
  assert.equal(balancePdf(b).getNumberOfPages(),3);
  const sheet = balanceWorkbook(b).getWorksheet("Balance");
  assert.ok(sheet.getCell("A3").value.includes(b.tax.declared.caption));
  assert.equal(sheet.getCell("A12").result,"Sumas iguales");
  assert.deepEqual(b.footer,totals);
  assert.equal(declaredVat([{month:"2025-02",form:null}],from,to),null);
  assert.equal(declaredVat([month("2025-03",0,"posted")],from,to).amount,"$0");
  assert.equal(declaredVat([month("2025-03",null,"posted")],from,to),null);
});
for (const [sales,cost,label] of [[450,200,"Utilidad del período"],[120,220,"Pérdida del período"],[10,10,"Sin utilidad ni pérdida"]]) {
  test(label + ": PDF y Excel",async () => {
    const b = build(fixture(sales,cost));
    assert.equal(b.rows.length,3);
    assert.equal(b.footer[1].name,label);
    assert.equal(b.notes.length, sales<cost ? 1 : 0);
    assert.equal(b.income[2][1], b.net);
    assert.equal(b.treasury.length,3);
    assert.equal(balancePdf(b).getNumberOfPages(),2);
    const copy = new ExcelJS.Workbook();
    await copy.xlsx.load(await balanceWorkbook(b).xlsx.writeBuffer());
    const sheet = copy.getWorksheet("Balance");
    assert.equal(sheet.getCell("A11").result,label);
    assert.equal(sheet.getCell("A12").result,"Sumas iguales");
    assert.equal(sheet.getCell("C10").result,sales+cost);
    assert.equal(sheet.getCell("H11").result,Math.max(sales-cost,0));
    assert.equal(sheet.getCell("G11").result,Math.max(cost-sales,0));
    assert.match(sheet.getCell("C10").formula,/SUM\(C7:C9\)/);
    assert.match(sheet.getCell("A12").formula,/COUNT\(C7:D9\)/);
    for (const [a,b] of [["C","D"],["E","F"],["G","H"],["I","J"]]) {
      assert.equal(sheet.getCell(a+"12").result,sheet.getCell(b+"12").result);
    }
  });
}

test("Cuatro decimales y períodos históricos sin tesorería posterior",() => {
  const b = prepareBalance(fixture(200.0001,100),data,"2024-02-01","2024-02-29");
  assert.equal(b.format(b.net),"100,0001");
  assert.equal(b.treasury.length,0);
  assert.match(b.fileName,/2024-02-01-al-2024-02-29/);
  assert.equal(b.company,data.entity.legal_name);
});

test("No certifica un descuadre pequeño, un dato omitido, un saldo mal clasificado ni un total repetido",() => {
  for (const change of [
    r => { r.rows[3].debits += 0.01; },
    r => { r.rows[1].credits = null; },
    r => { r.rows[1].gains = 0; },
    r => { r.rows.push(r.rows[3]); },
    r => { r.rows[1].code = "CV"; },
    r => { r.summary.balanced = false; },
    r => { r.rows = [r.rows[3]]; },
  ]) {
    const report = fixture(10,3);
    change(report);
    assert.throws(() => build(report));
  }
});

test("Repite encabezados en balances extensos y conserva nombres completos",() => {
  const report = fixture(200,180);
  const name = "Proveedores extranjeros con anticipos y comprobantes pendientes de conciliación";
  for (let i=0;i<80;i++) report.rows.unshift({...report.rows[0], code:"P"+i,account_name:name,
    debits:0,credits:0,debit_balance:0,assets:0});
  const b=build(report);
  assert.ok(balancePdf(b).getNumberOfPages()>=4);
  assert.equal(balanceWorkbook(b).worksheets[0].getCell("B7").value,name);
});
