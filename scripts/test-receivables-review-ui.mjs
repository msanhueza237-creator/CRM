import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  stdin: { resolveDir:process.cwd(), loader:"tsx", contents:`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { MemoryRouter } from "react-router-dom";
    import { ReceivablesReview } from "./src/modules/accounting/ReceivablesReview";
    const data = {entity:{id:"example"},profile:{role:window.testRole,permissions:["reconcile","post"]}};
    createRoot(document.getElementById("root")).render(<MemoryRouter initialEntries={["/?loteRevisado=1"]}>
      <main className="accounting-center-page" style={{padding:12,maxWidth:990,margin:"auto"}}>
        <ReceivablesReview data={data} busy="" runAction={async (_,fn)=>{await fn();return true;}} />
      </main>
    </MemoryRouter>);
  ` },
  bundle:true, write:false, format:"iife", jsx:"automatic", define:{ "process.env.NODE_ENV":'"production"' },
  plugins:[{name:"isolated-api",setup(b) {
    b.onLoad({ filter:/[/\\]accountingApi\.ts$/ },()=>({loader:"js", contents:`
      export async function getReceivablesControl(){
        window.calls = [];
        return {from:"2026-01-01",to:"2026-12-15",ledger:120000,account:"1.1.10",
          compared:{batchId:"b",cutoff:"2026-12-14",ledger:100000,amount:40000,count:1,difference:60000},
          issues:[{kind:"bank",folio:"F001",date:"2026-11-21",amount:60000,id:"doc",reconciliationId:"r",
            detail:"Conciliación sin abono identificado por su clave en Clientes. Revisar la cuenta transitoria."},
            {kind:"check",folio:"F002",date:"2027-01-08",amount:40000,id:"doc2",detail:"Cheque en cartera sin cotejo bancario."}]};
      }
      export async function reviewedReceipts(entity,batch,action) {
        window.calls.push(action.preview?"review":"post");
        return {reviewKey:"a".repeat(64),applied:!!action.confirmed,total:10000,
          items:[{folio:"F003",amount:10000,date:"2026-11-21",bank:5,sale:4,checks:5000,balance:2800,
            kind:"reasignar",previous:[{folio:"F004",amount:10000}]}],
          entries:action.confirmed?[{entry:6,folio:"F003",amount:10000}]:[]};
      }
      export async function reviewReceipt() {
        window.calls.push("preview");
        return {preview:{folio:"F001",amount:60000,date:"2026-11-21",bankEntry:2,saleEntry:1,debit:"2.1.99",credit:"1.1.10",reviewKey:"example"}};
      }
      export async function postReceipt(entity,id,key){
        window.calls.push([entity,id,key]);
        return {folio:"F001",amount:60000,entryNumber:3};
      }
    `}));
  }}],
});
const css = (await readFile("src/styles.css","utf8"))+"\n"+(await readFile("src/modules/accounting/accountingCenter.css","utf8"));
const browser=await chromium.launch({channel:"chrome",headless:true});
try {
  for (const [width,role] of [[1280,"administrador"],[390,"administrador"],[320,"administrador"],[390,"vendedor"]]) {
    const page=await browser.newPage({viewport:{width,height:900}});
    await page.route("**/*", route=>route.abort());
    page.setDefaultTimeout(4000);
    await page.setContent('<!doctype html><html lang="es"><meta charset="utf-8"><body><div id="root"></div></body></html>');
    await page.addStyleTag({content:css});
    await page.evaluate(value=>{window.testRole=value;},role);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByText("Partidas por revisar",{exact:false}).click();
    assert.match(await page.locator("main").innerText(),/14\/12\/2026/);
    await page.getByRole("searchbox").fill("F001");
    assert.equal(await page.locator("tbody tr").count(),1);
    const click=name=>page.getByRole("button",{name,exact:true}).click();
    await click("Revisar cobro");
    await page.getByText("Debe 2.1.99 · Haber 1.1.10").waitFor();
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.ok(overflow<=1, "overflow "+overflow+"px at "+width);
    await click("Cancelar");
    assert.deepEqual(await page.evaluate(()=>window.calls),["preview"]);
    await click("Revisar cobro");
    await click("Contabilizar cobro");
    assert.deepEqual(await page.evaluate(()=>window.calls),["preview","preview",["example","r","example"]]);
    if(role==="administrador") {
      await click("Revisar lote de cobros");
      await page.getByText(/Revertir asignación: F004/).waitFor();
      await page.getByText(/Cheques sin cambios/).waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth<=1));
      await click("Cancelar");
      assert.deepEqual(await page.evaluate(()=>window.calls.slice(3)),["review"]);
      await click("Revisar lote de cobros");
      await click("Contabilizar lote");
      assert.deepEqual(await page.evaluate(()=>window.calls.slice(3)),["review","review","post"]);
    } else assert.equal(await page.getByText("Revisar lote de cobros").count(),0);
    await page.close();
  }
} finally { await browser.close(); }
console.log("OK: control, corte, filtro, vista previa, cancelar y confirmar a 1280, 390 y 320 px.");
