import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const base=process.env.MANAGEMENT_UI_URL||'http://localhost:5187';
const api='https://fixture.example.invalid';
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5187','--strictPort'],{env:{...process.env,VITE_SUPABASE_URL:api,VITE_SUPABASE_ANON_KEY:'synthetic-fixture-key'},stdio:'pipe',windowsHide:true});
await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Vite fixture startup timed out')),20000);server.stdout.on('data',data=>{if(String(data).includes('Local:')){clearTimeout(timer);resolve();}});server.on('exit',code=>{clearTimeout(timer);reject(new Error(`Vite exited ${code}`));});});
const origin=new URL(api).origin;
const user={id:'22222222-2222-4222-8222-222222222222',email:'qa@example.invalid',aud:'authenticated',role:'authenticated',user_metadata:{full_name:'Fixture',role:'administrador'}};
const draft={sourceDocumentId:'33333333-3333-4333-8333-333333333333',folio:'1001',date:'2026-01-02',netClp:100000,kind:'estimate',amountClp:70000,evidence:'',scope:'mixed',lines:[{line:1,description:'Herramienta de prueba con descripcion extensa',quantity:2,netClp:100000,method:'margin',marginPercent:30,unitCostClp:null,sku:null,costClp:70000}]};
const scenario={available:true,documents:1,amountClp:70000,grossProfitClp:20000,operatingProfitClp:10000,remainingUnestimated:2,stale:0,unresolvedNotes:17};
const totals={sales:100000,costs:10000,expenses:10000,otherResults:0,grossProfit:90000,operatingProfit:80000,grossMargin:90,managementScenario:scenario};
const data={entity:{id:'entity',legal_name:'Fixture'},profile:{role:'administrador',permissions:['view','post']},accounts:[],periods:[],bankAccounts:[],bankTransactions:[],bankBalanceSnapshots:[],entries:[],receivables:[],payables:[],checks:[],paymentEvents:[],controls:[],batches:[],factoSyncRuns:[],factoReceivableSyncRuns:[],factoFreshness:{stale:false},summary:{},
 dashboard:{available:true,year:2026,from:'2026-01-01',to:'2026-12-04',basis:'mixed',warnings:[],current:totals,monthly:[],purchaseDocuments:[],latestSales:[],costCoverage:{},detail:{ledgerAvailable:true,sales:[],ledger:[]}},
 sources:[{id:draft.sourceDocumentId,source_type:'FACTO',document_type:'sales_invoice',folio:'1001',issued_on:draft.date,counterpart_name:'Cliente de prueba',currency:'CLP',status:'posted',data_quality:'validated'}]};
const browser=await chromium.launch({headless:true,channel:'chrome'});
await mkdir('outputs/management-costs',{recursive:true});
try{
 for(const width of [1440,390,320]){
  const context=await browser.newContext({viewport:{width,height:950}});
  const payload=Buffer.from(JSON.stringify({sub:user.id,role:'authenticated',exp:Math.floor(Date.now()/1000)+86400})).toString('base64url');
  await context.addInitScript(({key,user,payload})=>localStorage.setItem(key,JSON.stringify({access_token:`eyJhbGciOiJIUzI1NiJ9.${payload}.fixture`,refresh_token:'fixture',expires_at:Math.floor(Date.now()/1000)+86400,expires_in:86400,token_type:'bearer',user})),{key:`sb-${new URL(api).hostname.split('.')[0]}-auth-token`,user,payload});
  let records=[],saves=0,previews=0;const errors=[];
  await context.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin!==origin)return u.origin===new URL(base).origin?route.continue():route.abort();
   const headers={'Content-Type':'application/json','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Content-Range':'*/0'};
   if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
   let body=[];
   if(u.pathname.includes('/profiles'))body={id:user.id,role:'administrador',full_name:'Fixture',active:true};
   if(u.pathname.endsWith('/auth/v1/user'))body=user;
   if(u.pathname.endsWith('/bootstrap'))body=data;
   if(u.pathname.endsWith('/whatsapp-inbox'))body={conversations:[],summary:{conversations:0,unreadMessages:0,unreadConversations:0,newContacts:0},hasMore:false};
   if(u.pathname.endsWith('/management-cost-reviews')){
    if(req.method()==='GET')body=u.searchParams.has('sourceId')?{draft:{...draft,lines:[
      {...draft.lines[0],netClp:95000,costClp:66500},
      {...draft.lines[0],line:2,description:'envio',quantity:1,netClp:5000,costClp:3500},
    ]}}:{reviews:records};
    else{
     const p=req.postDataJSON();const rows=p.rows.map(r=>({...r,id:'review',revision:1,reviewedAt:'2026-12-04T17:00:00Z',counterpart:'Cliente de prueba',state:'active',detail:'Estimacion de gestion, no costo historico.'}));
     if(p.preview){
      if(previews===0){
       assert.equal(p.rows[0].amountClp,41560);
       assert.equal(p.rows[0].lines[1].method,'excluded_shipping');
       assert.equal(p.rows[0].lines[1].marginPercent,null);
       assert.equal(p.rows[0].lines[1].costClp,0);
      }
      previews++;body={preview:{rows,totalEstimatedClp:rows.reduce((s,r)=>s+r.amountClp,0),reviewKey:'verified'}};
     }
     else{assert.equal(p.confirmed,true);assert.equal(p.reviewKey,'verified');saves++;records=rows;body={saved:rows.length,ids:['review'],journalEntriesCreated:0,inventoryMovementsCreated:0,paymentsCreated:0};}
    }
   }
   return route.fulfill({status:200,headers,body:JSON.stringify(body)});
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`${base}/finanzas-contabilidad?view=cost-review`);
  const root=page.locator('.accounting-management-costs');
  try { await root.getByRole('heading',{name:'Revision de costos de gestion'}).waitFor({timeout:10000}); }
  catch(error){console.error({url:page.url(),errors,body:await page.locator('body').innerText()});throw error;}
  await root.getByRole('button',{name:/Nueva revision/}).click({timeout:10000});
  await root.getByLabel('Documento',{exact:true}).selectOption(draft.sourceDocumentId);
  const lines=root.locator('.accounting-management-line');
  await lines.nth(1).waitFor();
  assert.equal(await lines.first().locator('option[value=excluded_shipping]').count(),0);
  await lines.first().locator('select').selectOption('current_catalog');
  await lines.first().getByLabel('SKU').fill('ITEM');
  await lines.first().getByLabel('Costo unitario CLP').fill('20780');
  await lines.nth(1).locator('select').selectOption('excluded_shipping');
  assert.match(await lines.nth(1).innerText(),/Despacho fuera/);
  await root.getByLabel('Evidencia',{exact:true}).fill('Evidencia sintetica de prueba con aprobacion expresa de margen 30%.');
  await root.getByRole('button',{name:'Revisar propuesta'}).click();
  const save=root.getByRole('button',{name:'Guardar revisiones'});await save.waitFor();assert.equal(await save.isDisabled(),true);assert.equal(saves,0);
  assert.match(await root.innerText(),/41\.560/);
  assert.match(await root.innerText(),/Despacho fuera/);
  await root.locator('.accounting-report-confirmation input').check();await save.click();
  await root.getByRole('heading',{name:'Revisiones guardadas · 1'}).waitFor();assert.equal(saves,1);assert.equal(previews,1);
  assert.match(await root.innerText(),/Despacho fuera/);
  await root.getByLabel('Importar propuesta de costos').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'climactiva_management_cost_reviews_v1',rows:[{...draft,evidence:'Propuesta sintetica de prueba de carga, sin datos reales.'}]}))});
  await save.waitFor();assert.equal(await save.isDisabled(),true);assert.equal(saves,1);
  await root.getByRole('button',{name:'Cerrar propuesta'}).click();
  const issues=await page.evaluate(()=>{
   const out=[];if(document.documentElement.scrollWidth>innerWidth+2)out.push('page overflow');
   for(const el of document.querySelectorAll('.accounting-management-costs input:not([type=file]), .accounting-management-costs select, .accounting-management-costs button, .accounting-management-scenario dd')){
    const r=el.getBoundingClientRect();if(r.width&&r.height&&(r.left<0||r.right>innerWidth+2||el.scrollWidth>el.clientWidth+2))out.push({text:el.tagName+':'+el.textContent,left:r.left,right:r.right,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth});
   }return out;
  });await page.screenshot({path:`outputs/management-costs/reviews-${width}.png`,fullPage:true});
  assert.deepEqual(issues,[],`${width} layout`);assert.deepEqual(errors,[]);
  await context.close();
 }
 console.log('PASS desktop/mobile, source detail, preview before confirmation, explicit single save, file preview and layout. All API calls mocked; no real writes.');
}finally{await browser.close();server.kill();}
