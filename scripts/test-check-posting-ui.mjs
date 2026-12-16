import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = await build({
  stdin: { resolveDir:process.cwd(), loader:"tsx", contents:`
    import {createRoot} from "react-dom/client";
    import { CheckPosting } from "./src/modules/accounting/CheckPosting";
    const {deposit,role} = window.scenario;
    const check = {id:"check",bank_name:"Banco emisor",customer_name:"Cliente de prueba",check_number:"9988",amount_clp:10000,
      status:deposit?"deposited":"portfolio",source_status:deposit?"Inactivo":"Activo",bank_evidence_status:"pending",
      import_batch_id:"checks",settlement_bank_account_id:"bank",received_on:"2030-01-01",
      metadata:{allocations:[{source_document_id:"source",source_document_number:"601"}]},
      receipts:deposit?[{entry:{entry_number:10,status:"posted"},allocated_on:"2026-02-10",amount_clp:10000,status:"confirmed"}]:[]};
    const data={entity:{id:"entity"},profile:{role,permissions:["post","reconcile"]},
      checkPortfolio:{verified:true,batchId:"checks"},bankTransactions:[
        {id:"bank-tx",bank_account_id:"bank",transaction_date:"2026-02-10",credit:10000,debit:0,amount_clp:10000,currency:"CLP",
          description:"DEPOSITO CON DOCUMENTOS",operation_number:"777",reconciliation_status:"unmatched"}]};
    createRoot(document.getElementById("root")).render(<CheckPosting check={check} data={data} busy=""
      runAction={async (_,fn)=>{await fn(); return true;}}/>);
  ` },
  bundle:true,write:false,format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  plugins:[{name:"isolated-api",setup(b){
    b.onLoad({filter:/[/\\]accountingApi\.ts$/},()=>({loader:"js",contents:`
      export async function reviewCheck(input,action) {
        window.calls.push({input,action});
        const receipt=input.kind==="receipt";
        return {reviewKey:"example",kind:input.kind,amount:10000,number:"9988",folio:"601",date:"2026-02-10",
          applied:!!action.confirmed,entryNumber:action.confirmed?20:null,debit:receipt?"1.1.11":"2.1.99",
          credit:receipt?"1.1.10":"1.1.11",before:receipt?13000:null,after:receipt?3000:null};
      }
    `}));
  }}]
});
const css = (await readFile("src/styles.css","utf8"))+"\n"+(await readFile("src/modules/accounting/accountingCenter.css","utf8"));
const browser=await chromium.launch({channel:"chrome",headless:true});
try {
  for (const [width,deposit,role] of [[360,false,"administrador"],[1200,true,"administrador"],[390,false,"vendedor"]]){
    const page=await browser.newPage({viewport:{width,height:720}});
    page.setDefaultTimeout(3200);
    await page.setContent('<main id="root" class="accounting-center-page"></main>');
    await page.addStyleTag({content:css});
    await page.evaluate(s=>{window.scenario=s;window.calls=[];},{deposit,role});
    await page.addScriptTag({content:outputFiles[0].text});
    await page.locator(".check-posting").waitFor();
    if(role!=="administrador"){
      assert.equal(await page.locator("button").count(),0);
      continue;
    }
    await page.getByRole("button",{name:/Revisar/}).click();
    const dialog=page.getByRole("dialog");
    const preview=dialog.getByRole("button",{name:"Previsualizar asiento"});
    assert.ok(await preview.isDisabled());
    if(deposit) await dialog.locator("select").selectOption("bank-tx");
    else {
      assert.equal(await dialog.locator("input[type=date]").inputValue(),"");
      await dialog.locator("input[type=date]").fill("2026-02-10");
    }
    await dialog.locator("input:not([type])").fill("Comprobante 12345");
    await preview.click();
    await dialog.getByText(/Debe .*Haber/).waitFor();
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth && d.getBoundingClientRect().right<=window.innerWidth));
    assert.equal(await page.evaluate(()=>window.calls.length),1);
    await dialog.getByRole("button",{name:"Volver"}).click();
    await preview.click();
    await dialog.getByRole("button",{name:/Confirmar/}).click();
    await dialog.waitFor({state:"hidden"});
    const calls=await page.evaluate(()=>window.calls);
    assert.deepEqual(calls.map(c=>c.action),[{preview:true},{preview:true},{confirmed:true,reviewKey:"example"}]);
    assert.equal(calls[2].input.transactionId,deposit?"bank-tx":undefined);
    assert.equal(calls[2].input.receivedOn,deposit?undefined:"2026-02-10");
    assert.equal(calls[2].input.amount,undefined);
    await page.close();
  }
  console.log("Cheques: recepción móvil, depósito en escritorio, revisión y permisos OK");
} finally { await browser.close(); }
