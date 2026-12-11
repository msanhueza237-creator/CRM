// Local UI fixture. The API module is replaced before loading; no credentials or CRM requests.
import { createServer } from "vite";

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {MercadoPagoConnectionPanel} from '/src/modules/accounting/MercadoPagoConnectionPanel.tsx';
import '/src/styles.css';
import '/src/modules/accounting/accountingCenter.css';
createRoot(document.getElementById('root')).render(<main className="accounting-center-page" style={{padding:20,maxWidth:1100,margin:'auto'}}><MercadoPagoConnectionPanel entityId="fixture-company"/></main>);
`;

const server = await createServer({
  configFile: false,
  server: { host: "127.0.0.1", port: 4178, open: false },
  esbuild: { jsx: "automatic" },
  plugins: [{
    name: "mercado-pago-read-only-fixture", enforce: "pre",
    resolveId(id) {
      if (id.endsWith("lib/accountingApi")) return "\0mp-fixture-api";
      if (id === "/mp-fixture.jsx") return id;
    },
    load(id) {
      if (id === "/mp-fixture.jsx") return fixture;
      if (id === "\0mp-fixture-api") return `
export async function verifyMercadoPagoConnection() {
  await new Promise(resolve => setTimeout(resolve, 200));
  const scenario = new URLSearchParams(location.search).get('state');
  if (scenario === 'error') throw Error('Mercado Pago no acepto la credencial. Administracion debe revisarla.');
  const verified = scenario === 'verified';
  return {status: verified ? 'verified' : 'not_configured', checkedAt: '2026-12-11T17:00:00Z', mode: 'read_only',
    account: verified ? {id:'123456789',siteId:'MLC'} : null,
    reports: verified ? {configurationReadVerified:true,includesWithdrawals:true} : null};
}`;
    },
    configureServer(vite) {
      vite.middlewares.use("/mp-test", (_req, res) => {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Content-Security-Policy", "connect-src 'self' ws://127.0.0.1:*; form-action 'none'; object-src 'none'");
        res.end('<!doctype html><html lang="es"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mercado Pago - prueba local</title><div id="root"></div><script type="module" src="/mp-fixture.jsx"></script></html>');
      });
    },
  }],
});
await server.listen();
console.log(`${server.resolvedUrls.local[0]}mp-test`);
