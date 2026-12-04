import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

// Synthetic component fixture. The bundle contains no real API client or credentials.
const result = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {VerifiedFactoReturn} from './src/modules/accounting/VerifiedFactoReturn';
    function App() {
      const [mode,setMode]=React.useState('success');
      const [key,setKey]=React.useState(0);
      const [width,setWidth]=React.useState('100%');
      const [events,setEvents]=React.useState([]);
      window.fixtureMode=mode;
      window.recordFixtureEvent=event=>setEvents(prior=>[...prior,event]);
      return <main className="accounting-center-page" style={{width,maxWidth:960,margin:'auto',padding:12,boxSizing:'border-box'}}>
        <h1>Prueba aislada: sin datos reales</h1>
        <label>Escenario<select value={mode} onChange={e=>{setMode(e.target.value);setKey(key+1);setEvents([])}}>
          <option value="success">Correcto</option><option value="old-backend">Backend antiguo</option>
          <option value="preview-failure">Evidencia modificada</option><option value="refresh-failure">Fallo al refrescar</option>
        </select></label>
        <label>Ancho de prueba<select value={width} onChange={e=>setWidth(e.target.value)}>
          <option value="100%">Escritorio</option><option value="390px">390 px</option><option value="320px">320 px</option>
        </select></label>
        <VerifiedFactoReturn key={key} entityId="fixture-entity"
          source={{id:'fixture-note',source_type:'FACTO',document_type:'sales_credit_note',currency:'CLP',status:'validated',data_quality:'validated',issued_on:'2026-09-11',folio:'PRUEBA',counterpart_name:'Empresa ficticia'}}
          periods={[{status:'open',starts_on:'2026-09-01',ends_on:'2026-09-30'}]}
          onImported={async()=>{window.recordFixtureEvent('refresh');if(mode==='refresh-failure')throw new Error('fixture')}} />
        <output aria-label="Operaciones simuladas">{JSON.stringify(events)}</output>
      </main>;
    }
    createRoot(document.getElementById('root')).render(<App />);
  ` },
  bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'isolated-accounting-api', setup(b) {
    b.onLoad({ filter: /[/\\]accountingApi\.ts$/ }, () => ({ loader: 'js', contents: `
      export async function reviewFactoCostReturn(input) {
        window.recordFixtureEvent('preview');
        if(window.fixtureMode==='preview-failure')throw new Error('Cambio la evidencia. No se registro el ajuste.');
        const preview={id:input.sourceDocumentId,folio:'PRUEBA',date:'2026-09-11',invoiceId:'fixture-invoice',invoiceFolio:'ORIGINAL',
          originalCost:700000,otherReversals:0,amountClp:input.amountClp,remainingCost:700000-input.amountClp,reviewKey:'fixture-key'};
        if(window.fixtureMode!=='old-backend') {
          preview.kind=input.kind;
          if(input.kind==='undelivered') preview.unitEvidence={description:'Producto ficticio con nombre largo para comprobar su ajuste en la pantalla',quantity:1,unitCostClp:input.historicalUnitCostClp,managementReviewId:'fixture-review',revision:1};
        }
        return {preview};
      }
      export async function confirmFactoCostReturn(input,key) {
        if(key!=='fixture-key')throw new Error('Revision invalida');
        window.recordFixtureEvent('post');
        return {status:'posted',amountClp:input.amountClp,entryId:'fixture-entry'};
      }
    ` }));
  } }],
});
const css = await readFile('src/styles.css', 'utf8') + '\n' + await readFile('src/modules/accounting/accountingCenter.css', 'utf8');
const html = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><body><div id="root"></div><script>${result.outputFiles[0].text}</script></body></html>`;
const server = createServer((req, res) => {
  if (req.method !== 'GET' || req.url !== '/') { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; img-src data:", 'Cache-Control': 'no-store' });
  res.end(html);
});
server.listen(0, '127.0.0.1', () => console.log(`Isolated fixture: http://127.0.0.1:${server.address().port}/`));
process.on('SIGINT', () => server.close());
process.on('SIGTERM', () => server.close());
