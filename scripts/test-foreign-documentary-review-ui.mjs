import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const output=join(tmpdir(),'crm-foreign-documentary-review-ui');
await mkdir(output,{recursive:true});
const bundled=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react'; import {createRoot} from 'react-dom/client';
  import {ForeignDocumentaryReview} from './src/modules/accounting/ForeignDocumentaryReview';
  createRoot(document.getElementById('root')).render(<main className="accounting-center-page" style={{padding:12,maxWidth:960,margin:'auto'}}>
    <ForeignDocumentaryReview entityId="entity" sources={[1,2,3].map(n=>({id:String(n),folio:String(n),source_type:'FACTO',document_type:'purchase_document',status:'pending',data_quality:'pending',issued_on:'2026-11-22',counterpart_name:'Proveedor de prueba'}))}
      onReviewed={async()=>{window.calls.push({type:'refresh'});if(window.mode==='refresh-failure')throw Error('refresh failed')}} />
  </main>);`},bundle:true,write:false,format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'mock-api',setup(b){b.onLoad({filter:/[/\\]accountingApi\.ts$/},()=>({loader:'js',contents:`
    export async function getForeignReviewOperations(){return {operations:[{id:'op',reference:'TEST-IMPORT',title:'Importacion de herramientas de prueba'}]};}
    export async function previewForeignDocumentaryReview(input){window.calls.push({type:'preview',input});if(window.mode==='preview-failure')throw Error('Documento modificado');
      return {preview:{operation:{id:'op',reference:'TEST-IMPORT',title:'Importacion de herramientas de prueba'},documents:input.documentIds.map(id=>({id,folio:id,netClp:100})),netClp:input.documentIds.length*100,reviewKey:'fixture-key'}};}
    export async function confirmForeignDocumentaryReview(input,reviewKey){window.calls.push({type:'confirm',input,reviewKey});if(window.mode==='confirm-failure')throw Error('Resultado incierto');
      return {reviewed:input.documentIds.length,operationId:'op',netClp:input.documentIds.length*100,journalEntriesCreated:0,payablesCreated:0,inventoryMovementsCreated:0};}
  `}));}}]});
const css=await readFile('src/styles.css','utf8')+'\n'+await readFile('src/modules/accounting/accountingCenter.css','utf8');
const browser=await chromium.launch({headless:true,channel:'chrome'});
try {
  const context=await browser.newContext(); await context.route('**/*',route=>route.abort());
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  async function mount(mode='success') {
    await page.goto('about:blank');
    await page.setContent('<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div></html>');
    await page.addStyleTag({content:css});
    await page.evaluate(mode=>{window.calls=[];window.mode=mode;},mode);
    await page.addScriptTag({content:bundled.outputFiles[0].text});
    await page.getByRole('button',{name:'Previsualizar vinculacion'}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Previsualizar vinculacion'}).isDisabled(),true);
    assert.deepEqual(await page.evaluate(()=>window.calls),[]);
    for(const n of [1,2,3])await page.getByRole('checkbox',{name:new RegExp('^Factura '+n+' ')}).check();
    await page.getByLabel('Importacion',{exact:true}).selectOption('op');
    await page.getByLabel('Respaldo de la confirmacion').fill('Facturas revisadas y contabilizadas en Facto, correspondientes a esta importacion.');
  }
  await mount();
  await page.getByRole('button',{name:'Previsualizar vinculacion'}).click();
  const confirm=page.getByRole('button',{name:'Confirmar revision y vinculo'});
  await confirm.waitFor();assert.equal(await confirm.isDisabled(),true);
  for(const width of [1280,390,320]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,`overflow ${width}`);
    assert.match(await page.locator('main').innerText(),/Total neto: \$300/);
    await page.screenshot({path:join(output,`preview-${width}.png`),fullPage:true});
  }
  await page.getByLabel('Respaldo de la confirmacion').fill('Confirmacion corregida de las facturas de esta importacion en Facto.');
  assert.equal(await confirm.count(),0,'changing evidence invalidates preview');
  await page.getByRole('button',{name:'Previsualizar vinculacion'}).click();
  await page.getByRole('checkbox',{name:/^Confirmo/}).check();await confirm.click();await page.getByRole('status').waitFor();
  assert.equal((await page.evaluate(()=>window.calls)).filter(c=>c.type==='confirm').length,1);
  assert.equal(await confirm.count(),0);
  for(const mode of ['preview-failure','confirm-failure','refresh-failure']) {
    await mount(mode);await page.getByRole('button',{name:'Previsualizar vinculacion'}).click();
    if(mode==='preview-failure'){await page.getByRole('alert').waitFor();assert.equal(await confirm.count(),0);continue;}
    await page.getByRole('checkbox',{name:/^Confirmo/}).check();await confirm.click();await page.getByRole('alert').waitFor();
    if(mode==='confirm-failure')assert.equal(await confirm.isDisabled(),true);else assert.equal(await page.getByRole('status').count(),1);
    assert.equal((await page.evaluate(()=>window.calls)).filter(c=>c.type==='confirm').length,1);
  }
  assert.deepEqual(errors,[]);
  console.log(`Foreign documentary review UI passed at 1280/390/320. No network calls. Screenshots: ${output}`);
}finally{await browser.close();}
