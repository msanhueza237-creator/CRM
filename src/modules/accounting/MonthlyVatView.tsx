import { useEffect, useState } from "react";
import { Calculator, ExternalLink, FileUp, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import type { AccountingBootstrap } from "../../types/accounting";
import { candidatePayment, closureBlocks, dinTotal, reviewableDin, reviewForDraft, vatAccountProposal, vatReconciliation, type Din, type TaxForm, type TaxMonth } from "../../lib/monthlyVat";
import { readVat, updateVat } from "../../lib/monthlyVatApi";
import "./monthlyVat.css";

const money=(n:number)=>n.toLocaleString("es-CL",{style:"currency",currency:"CLP",maximumFractionDigits:4});
const today=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Santiago"}).format(new Date());
const monthName=(s:string)=>new Date(s+"-01T12:00:00Z").toLocaleString("es-CL",{month:"long",year:"numeric",timeZone:"UTC"});
const description=(e:unknown)=>e instanceof Error?e.message:"No se pudo completar la operación.";
const statusNames:Record<string,string>={draft:"Borrador",posted:"Contabilizado",validated:"Validado",voided:"Anulado",reversed:"Reversado",pending_review:"En revisión",suggested:"Sugerido"};
type Props={data:AccountingBootstrap;refresh:()=>unknown};
type Change=(action:"evidence"|"draft",item:Record<string,unknown>)=>Promise<void>;

export function MonthlyVatView({data,refresh}:Props) {
  const [year,setYear]=useState(Number(today().slice(0,4)));
  const [months,setMonths]=useState<TaxMonth[]>([]);
  const [selected,setSelected]=useState("");
  const [preview,setPreview]=useState<{forms:TaxForm[];errors:string[]}|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [reload,setReload]=useState(0);
  const entity=data.entity.id;
  useEffect(()=>{
    let active=true;
    setBusy(true);setError("");setMonths([]);
    readVat(entity,year+"-01-01",year+"-12-31").then(rows=>{
      if(active)setMonths(rows);
    }).catch(e=>{if(active)setError(description(e));}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[year,reload,entity]);
  const known=months.filter(m=>m.form);
  const last=known[known.length-1]?.form;
  const bridge=vatReconciliation(known);
  const show=months.find(m=>m.month===selected && m.form) ?? known[known.length-1];
  const pending=preview?.forms.filter(f=>f.month.startsWith(year+"-"))??[];
  function state(f:TaxForm) {
    if (pending.filter(other=>other.month===f.month || other.folio===f.folio).length>1) return "Duplicada en PDF";
    const prev=months.find(m=>m.month===f.month)?.form;
    if (!prev) return "Nueva";
    return Object.keys(f).every(k=>["hash","page"].includes(k) || prev[k as keyof TaxForm]===f[k as keyof TaxForm])?"Ya cargada":"Conflicto de folio o importes";
  }
  const toSave=pending.filter(f=>state(f)==="Nueva");
  async function inspect(file:File) {
    setBusy(true);setPreview(null);setError("");setNotice("");
    try {
      const {extractTaxForms}=await import("../../lib/taxPdf");
      setPreview(await extractTaxForms(file,data.entity.tax_id));
    } catch(e) {setError(description(e));}
    finally{setBusy(false);}
  }
  async function save(action:"import"|"evidence"|"draft",items:unknown[]) {
    setBusy(true);setError("");setNotice("");
    try {
      const count=await updateVat(entity,action,items);
      setNotice(action==="import"?count+" F29 guardados. No se generaron asientos.":action==="draft"?"Borrador creado en Contabilidad. No se ha contabilizado.":"Respaldos guardados. No se modificó la cartola.");
      setPreview(null);setReload(n=>n+1);
      if(action==="draft")void refresh();
    } catch(e) {setError(description(e));setBusy(false);}
  }
  const total=(field:"vat"|"imports")=>known.reduce((n,m)=>n+m.form![field],0);
  return <div className="vat-view accounting-view-stack">
    <section className="panel">
      <div className="vat-bar"><div><h2>Conciliación tributaria mensual</h2><span>{data.entity.legal_name} · IVA en pesos chilenos</span></div>
        <label>Año<select value={year} disabled={busy} onChange={e=>{setYear(Number(e.target.value));setSelected("");setNotice("");}}>
          {Array.from({length:10},(_,i)=>Number(today().slice(0,4))-i).map(y=><option key={y}>{y}</option>)}
        </select></label>
        <button type="button" className="ghost-button" disabled={busy} title="Actualizar conciliación" onClick={()=>{void refresh();setReload(n=>n+1);}}><RefreshCw size={16}/></button>
        <label className="primary-button vat-upload"><FileUp size={17}/> Cargar F29 o carpeta
          <input aria-label="Cargar PDF tributario" type="file" accept=".pdf,application/pdf" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void inspect(file);}}/></label>
      </div>
      <div className="vat-bar"><a href="https://www.sii.cl/servicios_online/1042-3266.html" target="_blank" rel="noreferrer">Consulta Integral F29 <ExternalLink size={14}/></a>
        <Link to="?view=reports">Balance de 8 columnas</Link></div>
      {busy && <p role="status">Procesando antecedentes…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {preview && <div className="vat-preview">
        <h3>Revisión del PDF · {year}</h3>
        <p>{pending.length} formularios del año seleccionado. Solo se guardarán los datos del F29, la página y la huella del PDF.</p>
        {preview.errors.filter(e=>!e.match(/ · \d{4}-\d{2}:/) || e.includes(" · "+year+"-")).map(e=><p role="alert" key={e}>{e}</p>)}
        {pending.length>0 && <div className="vat-scroll"><table><thead><tr>{["Mes","Folio","Débito","Créditos","Importación","IVA","Remanente","Total con recargos","Estado"].map(h=><th key={h}>{h}</th>)}</tr></thead>
          <tbody>{pending.map(f=><tr key={f.page}><td>{f.month}</td><td>{f.folio}</td>{[f.debit,f.credits,f.imports,f.vat,f.remaining,f.payable].map((v,i)=><td key={i}>{money(v)}</td>)}<td>{state(f)}</td></tr>)}</tbody></table></div>}
        <div className="vat-bar"><button type="button" className="ghost-button" disabled={busy} onClick={()=>setPreview(null)}>Cancelar</button>
          <button type="button" className="primary-button" disabled={busy || !months.length || !toSave.length} onClick={()=>void save("import",toSave)}><Save size={16}/> Guardar {toSave.length} F29 nuevos</button></div>
      </div>}
      {months.length>0 && <>
        <div className="vat-summary">{[
          ["F29 registrados",known.length+" de 12"],["IVA importaciones",last?money(total("imports")):"Sin datos"],
          ["IVA determinado",last?money(total("vat")):"Sin datos"],["Remanente"+(last?" · "+last.month:""),last?money(last.remaining):"Sin datos"],
        ].map(([label,value])=><div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
        {bridge && <details>
          <summary>Libro y F29 de {monthName(bridge.month)} · Diferencia {money(bridge.difference)}</summary>
          <div className="vat-scroll"><table><tbody>
            <tr><th scope="row">Saldo del libro al corte (crédito menos débito)</th><td>{money(bridge.net)}</td></tr>
            <tr><th scope="row">IVA determinado en {bridge.count} {bridge.count===1?"mes sin cierre":"meses sin cierre"}</th><td>{money(bridge.vat)}</td></tr>
            <tr><th scope="row">Crédito generado (F29 menos libro)</th><td>{money(bridge.credit)}</td></tr>
            <tr><th scope="row">Débito fiscal (libro menos F29)</th><td>{money(bridge.debit)}</td></tr>
            <tr><th scope="row">Reajustes comprobados con UTM</th><td>{money(bridge.indexation)}</td></tr>
            {!!bridge.unverified && <tr className="vat-warn"><th scope="row">Saldo inicial o arrastre por verificar</th><td>{money(bridge.unverified)}</td></tr>}
            <tr className="vat-current"><th scope="row">Remanente declarado (77)</th><td>{money(bridge.remaining)}</td></tr>
          </tbody></table></div>
          <p>Las diferencias no son asientos ni acreditan deuda o pago.</p>
        </details>}
        <div className="vat-scroll"><table><thead><tr>{["Período","Débito F29","Crédito sin arrastre","IVA determinado","Remanente","Cartola","Deuda TGR","Cierre IVA"].map(h=><th key={h}>{h}</th>)}</tr></thead>
          <tbody>{months.map(m=><tr key={m.month} className={show?.month===m.month?"vat-current":""}>
            <th scope="row">{m.form?<button type="button" onClick={()=>{
              setSelected(m.month);
              requestAnimationFrame(()=>document.getElementById("vat-detail")?.scrollIntoView({block:"start"}));
            }} disabled={busy}>{monthName(m.month)}</button>:monthName(m.month)}</th>
            {!m.form?<td colSpan={7}>{m.month>=today().slice(0,7)?"Período en curso o futuro":"Sin F29 cargado"}</td>:<>
              <td>{money(m.form.debit)}</td><td>{money(m.form.credits-m.form.carry)}</td>
              <td>{money(m.form.vat)}</td><td>{money(m.form.remaining)}</td>
              <td>{m.bankValid?"Vinculada":m.form.payable?"Por revisar":"Sin monto"}</td>
              <td>{m.proof?money(m.proof.debt)+" al "+m.proof.date:"Sin respaldo"}</td>
              <td>{m.status?statusNames[m.status]:closureBlocks(m).length?"Por revisar":"Listo para borrador"}
                {m.dinReview && <div className="vat-warn">DIN en revisión: {money(m.dinReview.pending)}</div>}
              </td></>}
          </tr>)}</tbody></table></div>
      </>}
    </section>
    {show && show.form && <MonthDetail key={entity+":"+show.month+":"+show.version+":"+JSON.stringify(show.carryReview)} month={show} form={show.form} data={data} busy={busy} change={(action,item)=>save(action,[item])}/>}
  </div>;
}

function MonthDetail({month:m,form:f,data,busy,change}:{month:TaxMonth;form:TaxForm;data:AccountingBootstrap;busy:boolean;change:Change}) {
  const [dins,setDins]=useState<Din[]>(m.dins);
  const [bankId,setBank]=useState(m.bankId??"");
  const [proof,setProof]=useState(m.proof);
  const [confirmed,setConfirmed]=useState(false);
  const [ack,setAck]=useState(false);
  const [defer,setDefer]=useState(false);
  const [acceptCarry,setAcceptCarry]=useState(false);
  const [reason,setReason]=useState("");
  const rows=data.bankTransactions.filter(tx=>candidatePayment(f,tx));
  const dirty=bankId!==(m.bankId??"") || JSON.stringify(proof)!==JSON.stringify(m.proof) || JSON.stringify(dins)!==JSON.stringify(m.dins);
  const canReview=!dirty && data.profile.role==="administrador" &&
    ["reconcile","entry","post"].every(p=>data.profile.permissions.includes(p));
  const eligible=canReview ? reviewableDin(m) : null;
  const adj=m.carryReview;
  const kind=adj && adj.amount>0?"gain":"loss";
  const proposal=adj && !m.entry && !adj.accountCode && canReview && data.profile.permissions.includes("config")
    ? vatAccountProposal(kind,data.accounts) : null;
  const canAdjust=canReview && !m.entry && adj?.posted && adj.accountCode &&
    adj.previous===m.priorCredit && adj.previous+adj.amount===f.carry;
  const carryReview=canAdjust && acceptCarry ? adj : null;
  const review=eligible && defer ? reviewForDraft(m,reason) : null;
  const issues=closureBlocks(m,review?.reason,!!carryReview);
  const identity={month:f.month,version:m.version};
  const edit=(i:number,delta:Partial<Din>)=>setDins(dins.map((item,j)=>i===j?{...item,...delta}:item));
  return <section id="vat-detail" className="panel vat-detail" style={{scrollMarginTop:105}}>
    <h2>{monthName(m.month)} · F29 {f.folio}</h2>
    <p>{f.kind} · Presentado el {f.filed} · Pág. {f.page}</p>
    <details><summary>Huella del PDF de origen</summary><code>{f.hash}</code></details>
    <div className="vat-scroll"><table><thead><tr><th>IVA del período</th><th>F29</th><th>Libro antes del cierre</th><th>F29 menos libro</th></tr></thead>
      <tbody>{([
        ["Débito fiscal (538)",f.debit,m.bookDebit],
        ["Crédito generado (537 − 504)",f.credits-f.carry,m.bookCredit],
        ["Arrastre declarado (504) y saldo anterior",f.carry,m.priorCredit],
        ["Crédito total (537)",f.credits,m.priorCredit+m.bookCredit],
      ] as const).map(([name,sii,book])=><tr key={name}><th scope="row">{name}</th><td>{money(sii)}</td><td>{money(book)}</td><td className={sii!==book?"vat-warn":""}>{money(sii-book)}</td></tr>)}</tbody>
    </table></div>
    <p>El arrastre puede incluir reajustes. IVA determinado: <b>{money(f.vat)}</b> · Remanente: <b>{money(f.remaining)}</b>.</p>
    <form onSubmit={e=>{e.preventDefault();void change("evidence",{...identity,dins,bankId:bankId||null,proof});}}>
      <fieldset disabled={busy || !data.profile.permissions.includes("reconcile")}>
        <legend>IVA de importaciones · DIN</legend>
        <p>F29 (535 y 553): {money(f.imports)} · DIN: {money(dinTotal(dins))} · Diferencia: <b>{money(f.imports-dinTotal(dins))}</b></p>
        {dins.map((din,i)=><div className="vat-fields" key={i}>
          <label>Número DIN<input required disabled={!!m.entry} pattern="[0-9]{6,15}-[0-9K]" placeholder="Número-DV" value={din.number} onChange={e=>edit(i,{number:e.target.value.toUpperCase()})}/></label>
          <label>Pago aduanero<input type="date" required min={m.month+"-01"} max={new Date(Date.UTC(+m.month.slice(0,4),+m.month.slice(5),0)).toISOString().slice(0,10)} disabled={!!m.entry} value={din.paid} onChange={e=>edit(i,{paid:e.target.value})}/></label>
          <label>Solo IVA (CLP)<input type="number" min="0.0001" step="0.0001" required disabled={!!m.entry} value={din.amount||""} onChange={e=>edit(i,{amount:Number(e.target.value)})}/></label>
          <label>Comprobante de pago<input minLength={3} maxLength={180} required disabled={!!m.entry} value={din.proof} onChange={e=>edit(i,{proof:e.target.value})}/></label>
          <button type="button" className="ghost-button" title="Quitar DIN" disabled={!!m.entry} onClick={()=>setDins(dins.filter((_,j)=>j!==i))}><Trash2 size={16}/></button>
        </div>)}
        {!m.entry && <button type="button" className="ghost-button" onClick={()=>setDins([...dins,{number:"",paid:"",amount:0,proof:""}])}><Plus size={16}/> Agregar DIN</button>}
        <h3>Pago del formulario</h3>
        <p>IVA {money(f.vat)} · PPM {money(f.ppm)} · Retención (151) {money(f.withheld)} · Otros {money(f.total-f.vat-f.ppm-f.withheld)} · Recargos netos {money(f.payable-f.total)}</p>
        <label>Cargo bancario por {money(f.payable)}
          <select value={bankId} onChange={e=>{setBank(e.target.value);setConfirmed(false);}}>
            <option value="">Sin vínculo bancario</option>
            {m.bankId && !rows.some(tx=>tx.id===m.bankId) && <option value={m.bankId} disabled>Movimiento no verificable</option>}
            {rows.map(tx=><option key={tx.id} value={tx.id}>{tx.transaction_date} · {data.bankAccounts.find(b=>b.id===tx.bank_account_id)?.account_name} · {tx.description} · {tx.operation_number||tx.reference||tx.id.slice(-8)} · {tx.id.slice(-6)}</option>)}
          </select>
        </label>
        {rows.length>1 && <p className="vat-warn">Hay {rows.length} cargos por el mismo importe. Verifica cuenta, fecha y referencia antes de vincular uno.</p>}
        {!!bankId && bankId!==m.bankId && <label className="vat-check"><input type="checkbox" required checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Verifiqué que el movimiento corresponde a este F29.</label>}
        <h3>Deuda tributaria del período</h3>
        <p>{m.proof?"Saldo respaldado al "+m.proof.date+": "+money(m.proof.debt):"Sin respaldo de Tesorería. Deuda no determinada."}</p>
        <label className="vat-check"><input type="checkbox" checked={!!proof} onChange={e=>setProof(e.target.checked?{date:"",debt:NaN,reference:""}:null)}/> Registrar saldo según comprobante de Tesorería</label>
        {proof && <div className="vat-fields">
          <label>Fecha de consulta<input type="date" required min={f.filed} max={today()} value={proof.date} onChange={e=>setProof({...proof,date:e.target.value})}/></label>
          <label>Deuda exigible (CLP)<input type="number" min="0" required value={Number.isFinite(proof.debt)?proof.debt:""} onChange={e=>setProof({...proof,debt:e.target.valueAsNumber})}/></label>
          <label>Referencia del respaldo<input minLength={3} maxLength={180} required value={proof.reference} onChange={e=>setProof({...proof,reference:e.target.value})}/></label>
        </div>}
        <button className="primary-button" type="submit" disabled={!dirty}><Save size={16}/> Guardar respaldos</button>
      </fieldset>
    </form>
    <h3>Cierre mensual de IVA</h3>
    {adj && <div className="vat-din-review">
      <strong>Reajuste de remanente · {money(adj.amount)}</strong>
      <p>F29 anterior, folio {adj.folio}: {money(adj.previous)} · UTM de origen {money(adj.fromUtm)} · UTM de destino {money(adj.toUtm)} · Arrastre (504) {money(f.carry)}</p>
      {m.entry && <p>Cuenta de reajuste: {adj.accountCode}</p>}
      {proposal && <Link to={"?view=accounts&vatAccount="+kind}>Preparar cuenta {proposal.code} · {proposal.name}</Link>}
      {!m.entry && !adj.accountCode && !proposal && <p>Revisar en el plan de cuentas la clasificación de {adj.amount>0?"ganancia":"pérdida"} por reajuste de IVA.</p>}
      {canAdjust && <label className="vat-check"><input type="checkbox" disabled={busy} checked={acceptCarry} onChange={e=>{setAcceptCarry(e.target.checked);setAck(false);}}/>
        Incluir en el borrador: debe {adj.amount>0?"IVA crédito fiscal":adj.accountCode}, haber {adj.amount>0?adj.accountCode:"IVA crédito fiscal"} por {money(Math.abs(adj.amount))}.
      </label>}
    </div>}
    {m.dinReview && <div className="vat-din-review">
      <strong>DIN {m.dinReview.number} · {money(m.dinReview.pending)} en revisión</strong>
      <p>IVA pagado: {money(m.dinReview.paidVat)} · Crédito declarado: {money(m.dinReview.appliedVat)}</p>
      <p>Motivo: {m.dinReview.reason}</p>
    </div>}
    {eligible && <div className="vat-din-review">
      <strong>DIN {eligible.number} · IVA pagado {money(eligible.paidVat)}</strong>
      <label className="vat-check"><input type="checkbox" disabled={busy} checked={defer} onChange={e=>{setDefer(e.target.checked);setAck(false);}}/>
        Usar solo {money(eligible.appliedVat)} del F29 y dejar {money(eligible.paidVat-eligible.appliedVat)} en revisión.
      </label>
      {defer && <label>Motivo y referencia del respaldo
        <input required disabled={busy} minLength={12} maxLength={180} value={reason}
          onChange={e=>{setReason(e.target.value);setAck(false);}}/>
        {!review && <span>Indica el motivo en al menos 12 caracteres.</span>}
      </label>}
    </div>}
    {m.entry?<Link to="?view=ledger">Ver en Contabilidad · {statusNames[m.status??""]}</Link>:<>
      {issues.length>0 && <p className="vat-warn">{issues.join(" · ")}</p>}
      {!issues.length && <>
        <p>Debe: IVA débito fiscal {money(f.debit)}. Haber: IVA crédito fiscal {money(f.debit-f.vat)} e impuestos por pagar {money(f.vat)}.</p>
        <label className="vat-check"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/> Revisé los respaldos y el arrastre. Crear solo un borrador, sin pago.</label>
        <button className="ghost-button" type="button" disabled={dirty || !ack || busy || !data.profile.permissions.includes("entry")} onClick={()=>void change("draft",{...identity,...(review && {dinReview:review}),...(carryReview && {carryReview})})}><Calculator size={16}/> Generar borrador de cierre</button>
      </>}
    </>}
  </section>;
}
