import type { vatAnnex } from "./monthlyVat";
import type { AccountingBootstrap, AccountingReport, AccountingReportRow } from "../types/accounting";

export const groups = ["Cuentas", "Sumas", "Saldos", "Inventario", "Resultado"];
export const headings = ["Código", "Nombre de la cuenta", "Débitos", "Créditos", "Deudor", "Acreedor", "Activo", "Pasivo", "Pérdidas", "Ganancias"];
const keys = ["debits", "credits", "debit_balance", "credit_balance", "assets", "liabilities", "losses", "gains"];

// El Libro Mayor admite cuatro decimales en CLP. Sumar unidades enteras evita descuadres de coma flotante.
const scale = 10_000;
function units(value: unknown) {
  if (typeof value !== "number" && !(typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value))) {
    throw new Error("El balance contiene importes incompletos. Revise el informe de origen.");
  }
  const n = Math.round(Number(value) * scale);
  if (!Number.isSafeInteger(n)) throw new Error("Importe fuera del rango de precisión del balance.");
  return n;
}

function amounts(row: AccountingReportRow) {
  return keys.map(key => units(row[key]));
}

function longDate(iso: string) {
  return new Date(iso + "T12:00:00Z").toLocaleDateString("es-CL", { dateStyle: "long", timeZone: "UTC" });
}

const reviews = [
  { title: "Inventarios", classes: ["inventory"],
    action: "Cotejar las existencias físicas con el inventario valorizado, las entradas de mercadería, las devoluciones y el costo de ventas." },
  { title: "Medios de pago y liquidaciones", classes: ["payment_processor","mercado_pago_clearing"],
    action: "El saldo contable no indica el dinero disponible. Conciliar cobros, retiros y comisiones con las cartolas." },
  { title: "Cuentas transitorias", classes: ["suspense_asset","suspense_liability"],
    action: "Identificar cada partida y revisar su respaldo sin compensar los saldos entre sí." },
  { title: "Apertura del ejercicio", classes: ["provisional_opening_equity"],
    action: "Cotejar la apertura con el balance de cierre del ejercicio anterior." },
  { title: "Cobros y pagos de Facto", classes: ["facto_receipts_clearing","facto_payments_clearing","internal_transfer_clearing"],
    action: "Vincular cada movimiento con su cartola y verificar los traspasos entre cuentas propias sin duplicar ingresos o gastos." },
  { title: "Respaldo bancario", classes: ["bank_balance_pending_asset","bank_balance_pending_liability"],
    action: "Revisar fecha, monto y comprobante antes de asignar cada movimiento a su cuenta definitiva." },
];

export function prepareBalance(report: AccountingReport, data: Pick<AccountingBootstrap, "entity" | "accounts">, from: string, to: string) {
  if (report.kind !== "balance8" || !report.summary) throw new Error("Falta el resumen del balance.");
  const summary = report.summary;
  const accounts = new Map(data.accounts.map(account => [account.code, account]));
  const rows = report.rows.filter(row => row.code !== "TOTAL").map(row => {
    const code = String(row.code ?? "").trim();
    const name = String(row.account_name ?? "").trim();
    if (!code || !name) throw new Error("Hay una cuenta sin código o nombre en el balance.");
    const values = amounts(row);
    const [d, h, sd, sa, a, p, l, g] = values;
    const account = accounts.get(code);
    const result = account ? ["income", "cost", "expense", "result"].includes(account.account_type) : Boolean(l || g);
    if (values.some(v => v < 0) || sd !== Math.max(0, d - h) || sa !== Math.max(0, h - d)
      || a + l !== sd || p + g !== sa || (result ? a || p : l || g)) {
      throw new Error("Revise los saldos y la clasificación de la cuenta " + code + ". No se generó el balance.");
    }
    return { code, name, values, result, classification: account?.classification ?? "" };
  });
  if (!rows.length) throw new Error("No hay movimientos contabilizados en este período.");
  const totals = keys.map((_, i) => rows.reduce((sum, row) => sum + row.values[i], 0));
  const source = report.rows.filter(row => row.code === "TOTAL");
  const net = totals[7] - totals[6];
  if (source.length !== 1 || new Set(rows.map(r => r.code)).size !== rows.length ||
      [amounts(source[0]), amounts(summary.totals)].some(ref => totals.some((v, i) => !Number.isSafeInteger(v) || v !== ref[i])) ||
      !summary.balanced || totals[0] !== totals[1] || totals[2] !== totals[3] ||
      totals[4] - totals[5] !== net || units(summary.netResult) !== net) {
    throw new Error("El balance no cuadra con el detalle de las cuentas. Revise el Libro Mayor antes de exportar.");
  }
  const gain = Math.max(0, net);
  const loss = Math.max(0, -net);
  const adjustment = [0, 0, 0, 0, loss, gain, gain, loss];
  const resultLabel = net > 0 ? "Utilidad del período" : net < 0 ? "Pérdida del período" : "Sin utilidad ni pérdida";
  const footer = [
    { name: "Subtotales", values: totals },
    { name: resultLabel, values: adjustment },
    { name: "Sumas iguales", values: totals.map((v,i) => v + adjustment[i]) },
  ];
  const digits = rows.some(row => row.values.some(n => n % 100)) ? 4 : 2;
  const format = new Intl.NumberFormat("es-CL", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const currency = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 0 });
  const money = (n: number) => (n < 0 ? "($" : "$") +
    (n % scale ? format : currency).format(Math.abs(n) / scale) + (n < 0 ? ")" : "");
  let sales = 0, cost = 0, otherIncome = 0, expenses = 0;
  for (const {result, classification, values} of rows) {
    if (!result) continue;
    if (classification === "net_sales") sales += values[7] - values[6];
    else if (classification === "cost_of_sales") cost += values[7] - values[6];
    else {
      otherIncome += values[7];
      expenses -= values[6];
    }
  }
  const gross = sales + cost;
  const income: [string, number][] = [
    ["Ventas netas", sales], ["Costo de ventas", cost], ["Resultado bruto", gross],
    ["Otros ingresos y ganancias", otherIncome],
    ["Otros gastos y pérdidas", expenses],
    [resultLabel, net],
  ];
  const notes = reviews.flatMap(({title, classes, action}) => {
    const entries = rows.flatMap(({ name, code, values, classification }) => {
      const balance = values[2] - values[3];
      if (!balance || !classes.includes(classification) || (classification === "inventory" && balance > 0)) return [];
      return [code + " " + name + ": saldo " + (balance > 0 ? "deudor" : "acreedor") + " de " + money(Math.abs(balance)) + "."];
    });
    return entries.length ? [{ title, body: [...entries, action].join(" ") }] : [];
  });
  const vat = rows.filter(r=>["vat_credit","vat_debit"].includes(r.classification));
  if (vat.length) notes.push({title:"IVA según Libro Mayor",body:vat.map(r=>{
    const value=r.values[2]-r.values[3];
    return r.name+": "+money(Math.abs(value))+(value>0?" deudor":value<0?" acreedor":"")+".";
  }).join(" ")+" La cuadratura aritmética no acredita deuda exigible ni pagos. Cotejar con F29, DIN, Tesorería y cartolas. Solo los asientos contabilizados modifican el balance."});
  // Tesorería devuelve el control actual, no una reconstrucción histórica del intervalo.
  const bank = summary.bankReality;
  const treasury: [string, number][] = [];
  let bankNote = "No hay un control de tesorería respaldado para esta consulta.";
  if (bank?.asOf && bank.basis !== "ledger" && bank.accounts.some(a => a.currency === "CLP" && a.verifiedAt)) {
    const clp = bank.accounts.filter(a => a.currency === "CLP");
    const last = clp.map(a => a.verifiedAt).filter(Boolean).sort().reverse()[0]!;
    if (clp.every(a => a.basis !== "ledger" && a.verifiedAt) && last >= from && last <= to) {
      treasury.push(["Disponible según tesorería", units(bank.availableClp)], ["Saldo según Libro Mayor", units(bank.ledgerClp)],
        ["Diferencia por conciliar", units(bank.varianceClp)]);
      bankNote = "Control actual en pesos. Respaldo más reciente: " + longDate(last) +
        ". Las fechas pueden variar por cuenta. La diferencia no se imputa al resultado.";
    } else {
      bankNote = "No se compara con tesorería: hay cuentas sin respaldo o el último respaldo en pesos (" + longDate(last) + ") está fuera del período.";
    }
  }
  return {
    rows, footer, digits, income, treasury, bankNote, notes, net,
    tax: null as ReturnType<typeof vatAnnex>,
    amount: (v: number) => v / scale,
    format: (v: number) => format.format(v / scale), money,
    company: data.entity.legal_name, rut: data.entity.tax_id,
    period: "Del " + longDate(from) + " al " + longDate(to),
    fileName: "balance-8-columnas-" + data.entity.tax_id.replace(/[^\dkK-]/g, "") + "-" + from + "-al-" + to,
  };
}

export type Balance = ReturnType<typeof prepareBalance>;
