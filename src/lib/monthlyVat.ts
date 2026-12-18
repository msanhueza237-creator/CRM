export type TaxForm = {
  month: string; rut: string; folio: string; filed: string; kind: string;
  debit: number; credits: number; carry: number; imports: number; remaining: number; vat: number;
  ppm: number; withheld: number; total: number; payable: number;
  hash: string; page: number;
};

export type Din = { number: string; paid: string; amount: number; proof: string };
export type DinReview = { number: string; paidVat: number; appliedVat: number; reason: string };
export type TreasuryProof = { date: string; debt: number; reference: string };
export type TaxMonth = {
  month: string; form: TaxForm | null; version: number; dins: Din[];
  bankId: string | null; bankDate: string | null; bankValid: boolean;
  proof: TreasuryProof | null; entry: string | null; status: string | null;
  bookDebit: number; bookCredit: number; priorDebit: number; priorCredit: number;
  isOpen: boolean;
  dinReview?: (DinReview & { pending: number }) | null;
};

export const normalizedRut = (v: string) => v.toUpperCase().replace(/[.\s-]/g, "");
const integer = (s: string) => {
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(s)) throw Error("Monto en pesos no reconocido.");
  const n = Number(s.replace(/\./g, ""));
  if (!Number.isSafeInteger(n)) throw Error("Monto fuera de rango.");
  return n;
};

// El compacto del SII imprime dos bloques Código / Glosa / Valor, no una tabla de ancho fijo.
export function parseCompact(parts: string[], company: string, hash: string, page: number): TaxForm | null {
  const text = parts.join(" ").replace(/\s+/g," ").trim();
  if (!/FORMULARIO\s*29\b/i.test(text) || !/\[15\]/.test(text)) return null;
  const rut = normalizedRut(text.match(/RUT\s*\[03\]\s*([\d.]+-[\dK])/i)?.[1] ?? "");
  if (!rut || rut !== normalizedRut(company)) throw Error("El RUT del F29 no corresponde a la empresa.");
  const period = text.match(/PER[IÍ]ODO\s*\[15\]\s*(\d{6})\b/i)?.[1];
  const folio = text.match(/FOLIO\s*\[07\]\s*(\d{5,16})\b/i)?.[1];
  const submission = text.match(/Fecha de Presentaci[oó]n\s+(Primitiva|Rectificatoria)\b.*?(\d{2})\/(\d{2})\/(\d{4})/i);
  if (!period || !/^\d{4}(0[1-9]|1[0-2])$/.test(period) || !folio || !submission) throw Error("Falta período, folio o fecha de presentación.");
  const month = period.slice(0,4)+"-"+period.slice(4);
  const filed = [submission[4],submission[3],submission[2]].join("-");
  if (new Date(filed).toISOString().slice(0,10) !== filed || filed.slice(0,7)<=month) throw Error("Fecha de presentación inválida.");
  const values = new Map<string, number>();
  const cells = parts.map(s=>s.trim()).filter(Boolean);
  const start = cells.findIndex(s => /^C[oó]digo/i.test(s));
  const end = cells.findIndex(s => /^TOTAL A PAGAR DENTRO/i.test(s));
  if (start < 0 || end <= start) throw Error("Formato no reconocido. Descarga el F29 compacto.");
  const wanted = new Set(["538","537","504","535","553","077","089","062","151","547","755","779"]);
  for (let i=start;i<end;i++) {
    const code=cells[i];
    if (!wanted.has(code) || !/^[A-ZÁÉÍÓÚ]/i.test(cells[i+1])) continue;
    if (values.has(code)) throw Error("Código repetido: "+code);
    values.set(code,integer(cells[i+2]));
    i+=2;
  }
  const get=(c:string)=>values.get(c) ?? 0;
  if (!["538","537","089","547"].every(k=>values.has(k))) throw Error("Faltan totales de IVA. Revisar el formulario.");
  const footer = cells.slice(end).join(" ");
  function charge(code: string) {
    const found=footer.match(new RegExp("\\b"+code+"\\s+([\\d.]+)\\s+[+=-]"));
    return found ? integer(found[1]) : 0;
  }
  const total=charge("91"), withCharges=charge("94");
  const debit=get("538"), credits=get("537"), vat=get("089"), remaining=get("077");
  const carry=get("504"), imports=get("535")+get("553");
  if (debit-credits!==vat-remaining || (vat && remaining) || carry+imports>credits || get("755") || get("779"))
    throw Error("IVA con diferencias o postergación. Requiere revisión individual.");
  if (get("547")!==total || total<vat+get("062")+get("151") ||
      (withCharges || charge("92") || charge("93") || charge("795")) && total+charge("92")+charge("93")-charge("795")!==withCharges)
    throw Error("El total o los recargos no cuadran con el F29.");
  return {month,rut,folio,filed,kind:submission[1],debit,credits,carry,imports,remaining,vat,
    ppm:get("062"),withheld:get("151"),total,payable:withCharges || total,hash,page};
}

export function dinTotal(rows: Din[]) {
  return rows.reduce((sum,din)=>sum+Math.round(din.amount*10000),0)/10000;
}

export function reviewableDin(m:TaxMonth) {
  const {form,dins}=m;
  if (!form || m.entry || dins.length!==1 || form.imports<=0 || dins[0].amount<=form.imports) return null;
  return {number:dins[0].number,paidVat:dins[0].amount,appliedVat:form.imports};
}

export function reviewForDraft(m:TaxMonth,reason:string):DinReview|null {
  const amounts=reviewableDin(m);
  const note=reason.trim();
  return amounts && note.length>=12 && note.length<=180 && note.replace(/\s/g,"").length>=8 && !/[\r\n\t]/.test(note)
    ? {...amounts,reason:note} : null;
}

export function closureBlocks(m:TaxMonth,reason?:string) {
  const f=m.form;
  if (!f) return ["Sin declaración cargada"];
  const issues:string[]=[];
  if (m.entry) issues.push("Ya existe un asiento vinculado");
  if (!m.isOpen) issues.push("Período no abierto");
  if (m.priorDebit!==0) issues.push("Débito anterior pendiente");
  if (m.bookDebit!==f.debit) issues.push("Diferencia de débito");
  if (m.priorCredit!==f.carry || m.bookCredit!==f.credits-f.carry) issues.push("Diferencia de crédito o arrastre; verificar reajustes");
  if (dinTotal(m.dins)!==f.imports && !reviewForDraft(m,reason??"")) issues.push("IVA de importación sin respaldo o con diferencia");
  if (!f.debit) issues.push("Sin débito que liquidar");
  return issues;
}

export function candidatePayment(f:TaxForm, tx:{currency:string; debit:number; amount_clp:number; transaction_date:string; reconciliation_status:string}) {
  return f.payable>0 && tx.currency==="CLP" && Number(tx.debit)===f.payable &&
    Number(tx.amount_clp)===-f.payable && tx.transaction_date>=f.filed && tx.reconciliation_status!=="ignored";
}

type Charge = Parameters<typeof candidatePayment>[1] & {description:string};
function fullMonths(months: TaxMonth[], from: string, to: string) {
  return months.filter(m=>m.month+"-01">=from && new Date(Date.UTC(+m.month.slice(0,4),+m.month.slice(5),0)).toISOString().slice(0,10)<=to)
    .sort((a,b)=>a.month.localeCompare(b.month));
}

// El código 77 es un saldo del último F29, no un movimiento ni una suma del período.
export function declaredVat(months: TaxMonth[], from: string, to: string) {
  const filed = fullMonths(months,from,to).filter(m => m.form);
  const last = filed[filed.length-1];
  if (!last?.form || !Number.isSafeInteger(last.form.remaining) || last.form.remaining < 0) return null;
  const amount = "$" + last.form.remaining.toLocaleString("es-CL");
  const pending = filed.filter(m => m.status !== "posted").length;
  const status = pending === 0 ? "F29 registrados con cierre" : pending === 1 ? "1 cierre pendiente" : pending + " cierres pendientes";
  const label = "Remanente de IVA declarado (F29) · " + last.month + ": " + amount;
  return { amount, month: last.month, status, label, caption: label + " · " + status + " · Informativo, no se suma al balance" };
}

export function vatAnnex(months:TaxMonth[],from:string,to:string,transactions:Charge[]) {
  const full=fullMonths(months,from,to);
  if(!full.some(m=>m.form))return null;
  const rows=full.map(m=>{
    const f=m.form;
    if (!f) return [m.month,"Sin F29",null,null,null,null,null,null,null,null,null,"Sin datos"];
    const candidates=transactions.filter(tx=>candidatePayment(f,tx) && tx.transaction_date<=to && /\b(SII|TGR|TESORER[IÍ]A)\b/i.test(tx.description));
    const state=m.bankValid && m.bankDate && m.bankDate<=to?"Vinculada":!f.payable?"Sin monto":candidates.length>1?"Revisar varios":candidates.length?"Candidato":"Sin vínculo";
    const dif=(n:number)=>Math.round(n*10000)/10000;
    return [m.month,f.debit,dif(f.debit-m.bookDebit),f.credits-f.carry,dif(f.credits-f.carry-m.bookCredit),
      f.imports,m.dins.length?dinTotal(m.dins):null,f.vat,f.remaining,f.payable,m.proof && m.proof.date<=to?m.proof.debt:null,state];
  });
  const notes=taxNotes(months,from,to);
  const missing=full.filter(m=>!m.form).length;
  const lines=[
    "Diferencias: F29 menos Libro Mayor antes del cierre de IVA. Crédito del mes = código 537 menos arrastre 504. La importación ya está incluida.",
    "Cartola: un candidato por monto y glosa no acredita pago. F29 total incluye otros impuestos y recargos. Sin datos no significa saldo cero.",
    "Solo meses completos del informe. Meses sin F29 cargado: "+missing+". Los formularios pueden haberse presentado después del cierre mensual.",
  ];
  const differences=full.filter(m=>m.form && !m.dinReview && m.form.imports!==dinTotal(m.dins));
  if (differences.length) lines.push("IVA de importación pendiente de cotejo con DIN: "+differences.map(m=>m.month).join(", ")+".");
  return {declared:declaredVat(full,from,to),headings:["Mes","Débito","Dif. débito","Crédito mes","Dif. crédito","Importación","IVA DIN","IVA determ.","Remanente","F29 total","Deuda TGR","Cartola"],rows,notes,lines};
}

export function taxNotes(months:TaxMonth[], from:string, to:string) {
  const clp=(n:number)=>"$"+n.toLocaleString("es-CL",{maximumFractionDigits:4});
  const included=fullMonths(months,from,to).filter(m=>m.form);
  if (!included.length) return [];
  const last=included[included.length-1];
  const sum=(field:"vat"|"imports"|"debit")=>clp(included.reduce((n,m)=>n+m.form![field],0));
  const paid=included.filter(m=>m.bankValid && m.bankDate && m.bankDate<=to);
  const due=included.filter(m=>m.proof && m.proof.date<=to);
  const outstanding=due.reduce((n,m)=>n+m.proof!.debt,0);
  const reviews=included.flatMap(m=>m.dinReview ? [
    m.month+" · DIN "+m.dinReview.number+": IVA pagado "+clp(m.dinReview.paidVat)+
    ", declarado "+clp(m.dinReview.appliedVat)+", en revisión "+clp(m.dinReview.pending)+"."
  ] : []);
  return [
    ...(reviews.length ? [{title:"Excedentes DIN sin aplicar",body:reviews.join(" ")}] : []),
    {title:"Conciliación tributaria mensual",body:included.length+" F29 registrados ("+(included.length<=12?included.map(m=>m.month).join(", "):included[0].month+" a "+last.month)+"). Débitos: "+sum("debit")+". IVA de importaciones incluido en los créditos: "+sum("imports")+". IVA determinado: "+sum("vat")+". Remanente declarado a "+last.month+": "+clp(last.form!.remaining)+". No se suman los remanentes mensuales."},
    {title:"Pagos y situación tributaria",body:paid.length+" pagos vinculados a cartolas al corte. "+included.filter(m=>m.status==="posted").length+" cierres de IVA contabilizados. "+(due.length?"Deuda según respaldos por período: "+clp(outstanding)+" ("+(due.length<=6?due.map(m=>m.month+" al "+m.proof!.date).join("; "):due.length+" respaldos por período")+"). ":"")+ (included.length-due.length)+" períodos declarados sin respaldo de deuda al corte. El total del F29 puede incluir PPM, retenciones y recargos. Las vinculaciones no modifican el Libro Mayor."}
  ];
}
