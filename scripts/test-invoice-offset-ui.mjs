import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  stdin: { resolveDir:process.cwd(), loader:"tsx", contents:`
    import { createRoot } from "react-dom/client";
    import { InvoiceOffset } from "./src/modules/accounting/InvoiceOffset";
    const invoice = {currency:"CLP", issued_on:"2026-02-12", balance_clp:11900, reported_balance_clp:11900};
    const data = {entity:{id:"e"},profile:{role:window.testRole,permissions:["reconcile","post"]},
      receivables:[{...invoice,id:"r",document_number:"99011",customer_tax_id:"11.111.111-1"},
        {...invoice,id:"x",document_number:"99013",customer_tax_id:"22222222-2"}]};
    const purchase = {...invoice,id:"p",supplier_name:"Prueba",supplier_tax_id:"11111111-1",document_number:"99012"};
    createRoot(document.getElementById("root")).render(<InvoiceOffset purchase={purchase} data={data}
      busy="" runAction={async (_,fn)=>{await fn();return true;}} />);
  ` },
  bundle:true, write:false, format:"iife", jsx:"automatic", define:{ "process.env.NODE_ENV":'"production"' },
  plugins:[{name:"isolated-db",setup(b) {
    b.onLoad({filter:/[/\\]lib[/\\]supabase\.ts$/},()=>({loader:"js", contents:`
      window.calls=[];
      export const supabase={rpc:async (name,args)=>{
        window.calls.push([name,args.p_confirm,args.p_key,args.p_receivable,args.p_payable,args.p_date]);
        return {data:{purchase:"99012",sale:"99011",issue:"2026-02-12",amount:11900,net:10000,
          vat:1900,date:args.p_date,assetPurchase:true,...(args.p_confirm?{entry:25}:{key:"checked"})}};
      }};
    `}));
  }}],
});
const css = (await readFile("src/styles.css","utf8"))+"\n"+(await readFile("src/modules/accounting/accountingCenter.css","utf8"));
const browser=await chromium.launch({channel:"chrome",headless:true});
try {
  for (const [width,role] of [[1280,"administrador"],[390,"administrador"],[320,"administrador"],[390,"vendedor"]]) {
    const page=await browser.newPage({viewport:{width,height:800}});
    page.setDefaultTimeout(3500);
    await page.route("**/*", route=>route.abort());
    await page.setContent('<!doctype html><html lang="es"><meta charset="utf-8"><body><div id="root"></div></body></html>');
    await page.addStyleTag({content:css});
    await page.evaluate(value=>{window.testRole=value;},role);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    if (role==="administrador") {
      const click=name=>page.getByRole("button",{name,exact:true}).click();
      await click("Compensar con venta");
      assert.equal(await page.locator("option").count(),2);
      await page.getByLabel("Factura de venta").selectOption("r");
      await page.getByLabel("Fecha del acuerdo").fill("2026-02-15");
      await page.getByLabel("Respaldo del acuerdo").fill("Descuento acordado de prueba");
      await page.getByRole("checkbox").check();
      await click("Previsualizar");
      assert.deepEqual(await page.evaluate(()=>window.calls),[]);
      await page.getByLabel("Referencia del registro").fill("RCV prueba 99012");
      await click("Previsualizar");
      const modal=page.getByRole("dialog");
      await modal.getByText(/Compra 99012 del .*Venta 99011/).waitFor();
      assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().width<=innerWidth+1),"overflow "+width);
      assert.ok(await page.getByLabel("Fecha del acuerdo").isDisabled());
      const preview=["accounting_invoice_offset",false,null,"r","p","2026-02-15"];
      assert.deepEqual(await page.evaluate(()=>window.calls),[preview]);
      await click("Volver");
      await click("Previsualizar");
      await click("Contabilizar compra y compensar");
      await modal.waitFor({state:"hidden"});
      assert.deepEqual(await page.evaluate(()=>window.calls),[preview,preview,[preview[0],true,"checked",...preview.slice(3)]]);
    } else assert.equal(await page.getByRole("button").count(),0);
    await page.close();
  }
  console.log("Vista de compensación: permisos, RUT, respaldo, confirmación y 1280/390/320 px verificados.");
} finally { await browser.close(); }
