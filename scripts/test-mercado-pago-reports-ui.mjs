import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
const result = { report: { id: "123", fileName: "fixture.csv" }, balanced: true, previewOnly: true, opening: 1000, closing: 900, credits: 100, debits: 200, difference: 0, controlRows: 4, evidencePath: "fixture.csv", errors: [], warnings: ["Las retenciones no son gastos."], comparison: { new: 3, duplicate: 0, review: 0 },
  importPlan: { key:"fixture-key",bankAccountId:"fixture",legacyThrough:"2026-05-19",counts:{new:1,registered:0,reserve:2,historical:0,review:0,period:0,unsupported:0},credits:0,debits:100,errors:[],items:[{eventKey:"key",rowNumber:2,decision:"new"}] },
  groups: [{ description: "payout", count: 1, credits: 0, debits: 100 }], rows: [{ rowNumber: 2,eventKey:"key", instant: "2026-12-01T14:00:00Z", sourceId: "123456789", description: "payout", amount: -100, kind: "withdrawal", comparison: "new" }] };
const server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 }, esbuild: { jsx: "automatic" }, plugins: [{
  name: "isolated-mp-review", enforce: "pre",
  resolveId(id) { if (id.endsWith("lib/accountingApi")) return "\0mp-api"; if (id === "/fixture.jsx") return id; },
  load(id) {
    if (id === "/fixture.jsx") return `import React from 'react';import{createRoot}from'react-dom/client';import{MercadoPagoReportsPanel}from'/src/modules/accounting/MercadoPagoReportsPanel.tsx';import'/src/styles.css';import'/src/modules/accounting/accountingCenter.css';createRoot(document.getElementById('root')).render(<main style={{padding:16,maxWidth:1100,margin:'auto'}}><MercadoPagoReportsPanel entityId="fixture"/></main>);`;
    if (id === "\0mp-api") return `export async function getMercadoPagoReports(){return {reports:[{id:'123',status:'enabled',beginDate:'2026-12-01T03:00:00Z',endDate:'2026-12-11T02:59:59Z'}]}};export async function reviewMercadoPagoReport(){return ${JSON.stringify(result)}};export async function downloadAccountingEvidence(){window.__downloaded=true;}export async function applyMercadoPagoReport(entity,report,key){if(key!=='fixture-key')throw Error('Bad review key');window.__applies=(window.__applies||0)+1;if(window.__failApply)throw Error('Resultado incierto, revisar');return {imported:1,credits:0,debits:100,excluded:2};}`;
  },
  configureServer(vite) { vite.middlewares.use("/test", (_req, res) => { res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><html lang="es"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/fixture.jsx"></script>'); }); },
}] });
let browser;
try {
  await server.listen(); browser = await chromium.launch({ headless: true, channel: "chrome" });
  for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport }); const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0] + 'test');
    await page.getByRole("button", { name: "Consultar reportes" }).click();
    await page.getByRole("button", { name: "Revisar reporte" }).click();
    await page.getByText("Saldos cuadrados", { exact: true }).waitFor();
    await page.getByRole("combobox", { name: "Filtrar eventos", exact: true }).selectOption("withdrawal");
    assert.equal(await page.getByText("123456789", { exact: true }).count(), 1);
    await page.getByRole("button", { name: "Original CSV" }).click();
    assert.equal(await page.evaluate(() => window.__downloaded), true);
    const apply=page.getByRole("button",{name:"Registrar movimientos",exact:true});
    assert.equal(await apply.isEnabled(),false);
    assert.equal(await page.evaluate(()=>window.__applies||0),0);
    await page.getByRole("checkbox").check();assert.equal(await apply.isEnabled(),true);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(overflow, false, `Page overflow at ${viewport.width}`);
    assert.deepEqual(errors, []);
    if (process.env.MP_SCREENSHOT_DIR) { await mkdir(process.env.MP_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: `${process.env.MP_SCREENSHOT_DIR}/mp-reports-${viewport.width}.png`, fullPage: true }); }
    await apply.click();await page.getByText("1 movimientos registrados",{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.__applies),1);
    await page.getByRole("button",{name:"Revisar reporte"}).click();assert.equal(await apply.isEnabled(),false);
    await page.getByRole("checkbox").check();await page.evaluate(()=>window.__failApply=true);await apply.click();
    await page.getByText("Resultado incierto, revisar",{exact:true}).waitFor();assert.equal(await apply.count(),0);assert.equal(await page.evaluate(()=>window.__applies),2);
    assert.deepEqual(errors,[]);
    console.log(`Mercado Pago review UI verified: ${viewport.width}px`); await page.close();
  }
} finally { await browser?.close(); await server.close(); }
