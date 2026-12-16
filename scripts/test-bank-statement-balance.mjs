import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {statementClosingBalance, readStatementClosings, validatedBankBalance} from '../supabase/functions/accounting-center/bank-statement-balance.ts';
import {parseBankControlNumber, bankControlValue} from '../src/modules/accounting/bankBalanceInput.ts';

const row = (row_number, transaction_date, amount, balance) => ({row_number,transaction_date,amount,balance,currency:'USD'});
const descending = [row(12,'2026-09-11',-11000,0.8),row(13,'2026-09-11',11000,11000.8),row(14,'2026-08-24',-23000,0.8),row(15,'2026-08-24',23000,23000.8)];
test('USD descending cartola closes after the outgoing invoice transfer, not the purchase of dollars',()=>{
  const result=statementClosingBalance(descending);
  assert.equal(result.order,'descending'); assert.equal(result.closing.balance,0.8); assert.equal(result.closing.row_number,12);
});
test('Ascending statements retain the last chronological balance',()=>{
  const rows=[...descending].reverse().map((r,i)=>({...r,row_number:i+1}));
  assert.equal(statementClosingBalance(rows).closing.balance,0.8);
  assert.equal(statementClosingBalance(rows).order,'ascending');
});
test('Uncertain same-day order, mixed dates, missing closing balance and inconsistent running balances fail closed',()=>{
  assert.equal(statementClosingBalance(descending.slice(0,2)).closing,null);
  assert.equal(statementClosingBalance(descending.map((r,i)=>({...r,balance:i===0?null:r.balance}))).closing,null);
  assert.equal(statementClosingBalance(descending.map((r,i)=>({...r,balance:i===0?80:r.balance}))).closing,null);
  assert.equal(statementClosingBalance([row(1,'2026-09-10',1,1),row(2,'2026-09-12',1,2),row(3,'2026-09-11',1,3)]).closing,null);
  assert.equal(statementClosingBalance([row(1,'2026-09-11',10,10)]).closing.balance,10);
});
test('Full imported rows include duplicate debits and replace the old intermediate balance read model', async()=>{
  const batch={id:'batch',row_count:4,created_at:'2026-09-15T01:12:41Z',summary:{currency:'USD'}};
  const transactions=[{id:'deposit',import_batch_id:'batch',bank_account_id:'usd',transaction_date:'2026-09-11',exchange_rate:956,balance:11000.8,metadata:{source_row:13}}];
  const result=await readStatementClosings(async query=>{
    assert.match(query,/accounting_import_rows/);
    return descending.map((r,i)=>({row_number:r.row_number,normalized_data:r,status:i===0?'duplicate':'imported'}));
  },[batch],transactions);
  assert.equal(result.closingRows[0].balance,0.8); assert.equal(result.closingRows[0].exchange_rate,956);
  assert.deepEqual(result.warnings,{}); assert.equal(result.excludedBatches.has('batch'),true);
});
test('An incomplete confirmed file is never advertised as a closing balance',async()=>{
  const result=await readStatementClosings(async()=>[],[{id:'batch',row_count:4,summary:{bank_account_id:'usd'}}],[]);
  assert.equal(result.closingRows.length,0); assert.match(result.warnings.usd,/todas sus filas/);
});
test('Uploading a historical file later does not regress the available balance date',async()=>{
  const batches=[{id:'old',row_count:1,created_at:'2026-09-16',summary:{bank_account_id:'usd',statement_balance:{transaction_date:'2026-08-01',exchange_rate:956}}},
    {id:'new',row_count:4,created_at:'2026-09-15',summary:{bank_account_id:'usd',statement_balance:{transaction_date:'2026-09-11',exchange_rate:956}}}];
  const result=await readStatementClosings(async query=>{
    assert.match(query,/batch_id=eq.new/); return descending.map(r=>({row_number:r.row_number,normalized_data:r,status:'imported'}));
  },batches,[]);
  assert.equal(result.closingRows[0].balance,0.8);
});
test('USD confirmation requires the explicit exchange rate, retains cents, and never turns garbage into zero',()=>{
  assert.deepEqual(validatedBankBalance(0.8,'USD',956),{balance:0.8,exchangeRate:956,balanceClp:764.8});
  assert.equal(validatedBankBalance(0,'USD',956).balance,0);
  assert.equal(validatedBankBalance(1000,'CLP',undefined).exchangeRate,1);
  for (const balance of ['',null,undefined,'bad',NaN,Infinity,-1]) assert.throws(()=>validatedBankBalance(balance,'USD',956));
  for (const rate of [undefined,null,0,-1,NaN,Infinity,'956']) assert.throws(()=>validatedBankBalance(0.8,'USD',rate),/tipo de cambio/);
});
test('Money input accepts Chilean cents and does not silently change invalid values into zero',()=>{
  for (const value of ['0,80','0.80']) assert.equal(parseBankControlNumber(value),0.8);
  assert.equal(parseBankControlNumber('11.000,80'),11000.8); assert.equal(parseBankControlNumber('1.000'),1000);
  assert.equal(parseBankControlNumber('80'),80); assert.equal(bankControlValue(0.8),'0,8');
  for (const value of ['','abc','1,2,3','USD 80','1.2.3']) assert.ok(Number.isNaN(parseBankControlNumber(value)));
});

const source=await readFile('supabase/functions/accounting-center/index.ts','utf8');
const tree=ts.createSourceFile('index.ts',source,ts.ScriptTarget.Latest,true);
function handler(names,deps) {
  const functions=names.map(name=>tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(tree));
  const compiled=ts.transpileModule(functions.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return new Function(...Object.keys(deps),compiled+';return '+names[0])(...Object.values(deps));
}

const money=x=>Number(x||0);
async function runBalance({shared=false,missing=false,previous=false,partial=false,ambiguous=false}={}) {
  const movements=[row(12,'2026-12-10',30,125),row(13,'2026-12-10',-5,95),row(14,'2026-12-09',10,100)];
  const imported=movements.map(r=>({row_number:r.row_number,normalized_data:{...r,currency:'CLP'},status:'imported'}));
  const transactions=imported.map(r=>({...r.normalized_data,id:'tx'+r.row_number,bank_account_id:'bank',import_batch_id:'batch',exchange_rate:1,metadata:{source_row:r.row_number}}));
  if (missing) {imported[0].status='duplicate';transactions.shift();}
  if (ambiguous) imported[0].normalized_data.balance=123;
  const batch={id:'batch',summary:{bank_account_id:'bank'},row_count:3};
  const writes=[];
  const ledger=new Map([['bank','account']]);
  if (shared) ledger.set('peer','account');
  const post=handler(['postBankBalanceAdjustments'],{
    asObject:x=>x||{},numeric:money,readStatementClosings,periodForDate:()=> 'month',
    selectAllRows:async(_,query)=>{
      if (query.startsWith('accounting_import_batches?')) return [batch];
      if (query.startsWith('accounting_import_rows?')) return partial?imported.slice(1):imported;
      assert.match(query,/^accounting_journal_lines/);
      return [{debit_clp:110,credit_clp:0}];
    },
    selectRows:async(_,query)=>{
      assert.match(query,/entry_date=eq.2026-12-10&idempotency_key=like.bank-statement-balance:v2:bank:\*/);
      return previous?[{id:'other-control'}]:[];
    },
    postingLine:(_,accountId,debit,credit)=>({accountId,debit,credit}),
    postAutomatedEntry:async(_,profile,input)=>writes.push(input),
  });
  await post({}, {},'entity',transactions,[],ledger,new Map());
  return writes;
}

test('Posting uses the verified descending statement close, not the last ingested row',async()=>{
  const writes=await runBalance();
  assert.equal(writes.length,1);
  assert.equal(writes[0].idempotencyKey,'bank-statement-balance:v2:bank:tx12');
  assert.equal(writes[0].lines[0].metadata.statement_balance_clp,125);
  assert.equal(writes[0].lines[0].debit,15);
});
test('No automatic adjustment from a shared ledger, partial or uncertain evidence, or a prior control',async()=>{
  for(const flag of ['shared','missing','partial','previous','ambiguous']) {
    assert.deepEqual(await runBalance({[flag]:true}),[],flag);
  }
});
test('An exact overlap in another account blocks the batch without merging; ordinary reimports stay idempotent',async()=>{
  const incoming={transaction_date:'2026-09-01',operation_number:'567',amount:-100,balance:560,currency:'CLP',description:'TEF',row_number:12,fingerprint:'a'};
  let peer={...incoming,id:'row',fingerprint:'b'}, same=[], excluded=[];
  const check=handler(['existingBankDuplicateRows','verifiedLegacyBankCopies','bankSemanticKey','bankOperationKey','meaningfulBankReference'],{
    asObject:x=>x,requiredUuid:x=>x,numeric:money,normalizeText:x=>x,normalizeDocumentNumber:x=>String(x||''),
    HttpError:class extends Error { constructor(status,message){super(message);this.status=status;} },
    selectAllRows:async(_,q)=>{
      if(q.startsWith('accounting_bank_accounts?')){assert.match(q,/ledger_account_id=eq.ledger/);return [{id:'peer'}];}
      if(q.includes('reconciliation_status=eq.ignored')){
        assert.match(q,/bank_account_id=eq.bank&.*metadata->>duplicate_of=not.is.null/);
        return excluded;
      }
      assert.match(q,/reconciliation_status=neq.ignored/);
      return q.includes('bank_account_id=in.(peer)')?[peer]:same;
    }
  });
  const run=()=>check({},'entity',{id:'bank',institution:'Scotiabank',ledger_account_id:'ledger',currency:'CLP'},[incoming],true);
  await assert.rejects(run,e=>e.status===409);
  excluded=[{...incoming,metadata:{duplicate_of:'wrong'}}];
  await assert.rejects(run,e=>e.status===409);
  excluded=[{...incoming,metadata:{duplicate_of:'row'}}];
  await assert.rejects(run,e=>e.status===409);
  excluded=[{...incoming,metadata:{duplicate_of:'row',duplicate_reason:'verified_statement_overlap'}}];
  assert.deepEqual([...(await run())],[12]);
  await assert.rejects(check({},'entity',{id:'bank',institution:'Scotiabank',ledger_account_id:'ledger',currency:'CLP'},
    [incoming,{...incoming,row_number:13}],true),e=>e.status===409);
  for(const changed of [{balance:null},{balance:570},{operation_number:'0'},{amount:100},{currency:'USD'},{description:'OTHER'}]){
    peer={...incoming,...changed};assert.equal((await run()).size,0);
  }
  same=[{...incoming,id:'same'}];peer={...incoming};
  assert.deepEqual([...(await run())],[12]);
});
test('Scotiabank CLP: a legacy overlap needs a live original, an excluded copy and its posted reversal',async()=>{
  const tx={transaction_date:'2026-10-26',operation_number:'1234',amount:-100,balance:600,currency:'CLP',description:'TEF',row_number:12,fingerprint:'a'};
  const meta={duplicate_of:'other',ledger_reversal_id:'rev',duplicate_review:'review1',ledger_review:'review2',ledger_reversal_pending:false};
  const journal=(id,status,ref,reversal_of=null)=>({
    id,status,entry_date:tx.transaction_date,currency:'CLP',idempotency_key:'bank-transaction:'+ref,reversal_of,
    accounting_journal_lines:[
      {account_id:'ledger',debit_clp:reversal_of?100:0,credit_clp:reversal_of?0:100},
      {account_id:'hold',debit_clp:reversal_of?0:100,credit_clp:reversal_of?100:0},
    ],
  });
  const original=journal('kept','posted','other'),copy=journal('ignored','reversed','copy'),rev=journal('rev','posted','unused','ignored');
  let entries=[original,copy,rev],metadata=meta;
  const check=handler(['existingBankDuplicateRows','verifiedLegacyBankCopies','bankSemanticKey','bankOperationKey','meaningfulBankReference'],{
    asObject:x=>x,requiredUuid:x=>x,numeric:money,normalizeText:x=>x,normalizeDocumentNumber:x=>String(x||''),
    HttpError:class extends Error {constructor(status,message){super(message);this.status=status;}},
    selectAllRows:async(_,q)=>{
      assert.match(q,/entity_id=eq.entity/);
      if(q.startsWith('accounting_bank_accounts?'))return [{id:'peer'}];
      if(q.startsWith('accounting_journal_entries?')){
        assert.match(q,/id.in.\(rev\).*bank-transaction:copy,bank-transaction:other/);
        return entries;
      }
      if(q.includes('reconciliation_status=eq.ignored')) return [{...tx,id:'copy',metadata}];
      return q.includes('bank_account_id=in.(peer)')?[{...tx,id:'other'}]:[];
    }
  });
  const run=()=>check({},'entity',{id:'bank',institution:'Scotiabank',ledger_account_id:'ledger',currency:'CLP'},
    [tx,{...tx,row_number:13,amount:42,balance:642,operation_number:'2244'}],true);
  assert.deepEqual([...(await run())],[12]);
  for(const patch of [{duplicate_reason:'other'},{ledger_reversal_pending:true},{ledger_review:null},{duplicate_of:'copy'}]){
    metadata={...meta,...patch};
    await assert.rejects(run,e=>e.status===409);
  }
  metadata=meta;
  for(const broken of [[original,copy],[copy,rev],[{...original,status:'reversed'},copy,rev],
    [original,{...copy,status:'posted'},rev],[original,copy,{...rev,reversal_of:'other'}],
    [original,copy,{...rev,entry_date:'2026-10-25'}],[original,copy,{...rev,status:'draft'}],
    [original,copy,{...rev,accounting_journal_lines:copy.accounting_journal_lines}],
    [original,copy,{...rev,currency:'USD'}]]){
    entries=broken;
    await assert.rejects(run,e=>e.status===409);
  }
});
test('A stale reconciliation screen cannot propose or confirm an excluded copy',async()=>{
  for(const name of ['proposeReconciliation','confirmReconciliation']){
    const fn=handler([name],{
      asObject:x=>x,requiredUuid:x=>x,selectRows:async()=>[{reconciliation_status:'ignored'}],
      HttpError:class extends Error {constructor(status,message){super(message);this.status=status;}},
    });
    const input={transactionId:'tx',links:[{targetId:'doc'}]};
    await assert.rejects(name==='proposeReconciliation'?fn({},input):fn({},{},input),e=>e.status===409);
  }
});
const code=ts.transpileModule(tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='confirmBankBalance').getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
test('Actual confirmation handler sends USD amount and conversion without creating journals or payments',async()=>{
  const writes=[];
  class HttpError extends Error {constructor(status,message){super(message);this.status=status;}}
  const deps={requiredUuid:x=>x,requiredDate:x=>x,accountingToday:()=> '2026-09-15',HttpError,validatedBankBalance,optionalText:x=>x,
    selectRows:async()=>[{currency:'USD'}],upsertRows:async(_,table,rows)=>{writes.push({table,rows});return [{id:'snapshot'}];},
    insertRows:async(_,table,rows)=>{writes.push({table,rows});return [];}};
  const fn=new Function(...Object.keys(deps),`${code};return confirmBankBalance`)(...Object.values(deps));
  const input={entityId:'entity',bankAccountId:'usd',asOfDate:'2026-09-15',balance:0.8,exchangeRate:956};
  await fn({}, {id:'user'},input);
  assert.deepEqual(writes.map(w=>w.table),['accounting_bank_balance_snapshots','accounting_audit_events']);
  assert.equal(writes[0].rows[0].balance,0.8);assert.equal(writes[0].rows[0].balance_clp,764.8);
  assert.ok(writes[0].rows[0].updated_at);
  writes.length=0;
  await assert.rejects(()=>fn({}, {id:'user'},{...input,exchangeRate:undefined}),e=>e.status===400);
  await assert.rejects(()=>fn({}, {id:'user'},{...input,balance:'abc'}),e=>e.status===400);
  await assert.rejects(()=>fn({}, {id:'user'},{...input,asOfDate:'2026-09-16'}),e=>e.status===400);
  assert.equal(writes.length,0);
});
