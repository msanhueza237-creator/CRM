-- A receipt transfers an existing invoice balance to cheques. Only a separate,
-- evidenced deposit can release a previously booked bank suspense credit.
begin;
create or replace function public.accounting_review_facto_check(
  p_entity uuid, p_actor uuid, p_batch uuid, p_check uuid, p_sales uuid,
  p_received date, p_deposit uuid, p_evidence text, p_key text
) returns jsonb language plpgsql security invoker set search_path = pg_catalog, public
as $review$
declare
  k accounting_checks%rowtype;
  src accounting_source_documents%rowtype;
  ar accounting_receivables%rowtype;
  tx accounting_bank_transactions%rowtype;
  receipt accounting_receivable_allocations%rowtype;
  original jsonb;
  allocation jsonb;
  current_batch uuid;
  cutoff date;
  reported date;
  today_cl date := (now() at time zone 'America/Santiago')::date;
  book_date date;
  sales_id uuid;
  journal uuid;
  reconciliation uuid;
  staged uuid;
  open_period uuid;
  debit_account uuid;
  credit_account uuid;
  bank_account uuid;
  clients uuid;
  portfolio uuid;
  suspense uuid;
  book numeric;
  paid numeric;
  unpaid numeric;
  amount numeric;
  proof text := btrim(p_evidence);
  action_name text := case when p_deposit is null then 'receipt' else 'deposit' end;
  result jsonb;
  fingerprint text;
  entry_key text;
  entry_no bigint;
  detail jsonb;
begin
  if auth.role() is distinct from 'service_role' or not exists (
    select from profiles where id=p_actor and active and role='administrador'
  ) or not exists (select from accounting_entities where id=p_entity and active)
  then raise exception 'Acceso no autorizado'; end if;
  if (p_received is null) = (p_deposit is null) or proof is null or length(proof) not between 8 and 240
    then return jsonb_build_object('blocked','Indica la fecha o el depósito y la referencia del comprobante.'); end if;

  -- Serialize confirmations, including with the legacy, multi-request importer.
  -- Do not hold locks between the interactive preview and confirmation.
  if p_key is not null then
    set local lock_timeout='2s';
    lock table accounting_import_batches, accounting_import_rows, accounting_checks,
      accounting_facto_sync_leases, accounting_receivables, accounting_receivable_allocations,
      accounting_reconciliations, accounting_reconciliation_links, accounting_bank_transactions,
      accounting_journal_entries, accounting_journal_lines in share row exclusive mode nowait;
  end if;
  if exists(select from accounting_facto_sync_leases where entity_id=p_entity and expires_at>now())
    then return jsonb_build_object('blocked','Hay una sincronización en curso. Espera a que termine.'); end if;

  select id,(created_at at time zone 'America/Santiago')::date into current_batch,reported
  from accounting_import_batches where entity_id=p_entity and source_type='CHECKS'
    and import_profile='facto_checks_banco_estado' and status in ('imported','partial')
  order by created_at desc,id desc limit 1;
  if current_batch is null or current_batch is distinct from p_batch or not exists (
    select from accounting_import_batches b where b.id=current_batch and b.status='imported' and b.error_count=0
    and b.row_count>0 and b.row_count=(select count(*) from accounting_import_rows i where i.batch_id=b.id)
    and not exists(select from accounting_import_rows i where i.batch_id=b.id and
      (i.status not in ('imported','duplicate') or cardinality(i.validation_errors)>0)))
    then return jsonb_build_object('blocked','El último informe de cheques cambió o está incompleto.'); end if;
  select * into k from accounting_checks where id=p_check and entity_id=p_entity and import_batch_id=p_batch;
  if not found or k.bank_evidence_status<>'pending' or k.source_business_key is null
    or not coalesce((k.status='portfolio' and k.source_status='Activo')
                 or (k.status='deposited' and k.source_status='Inactivo'),false)
    or jsonb_array_length(k.metadata->'allocations') is distinct from 1
    or exists(select from accounting_checks x where x.entity_id=p_entity and x.id<>p_check
       and ltrim(x.check_number,'0')=ltrim(k.check_number,'0') and (x.amount_clp=k.amount_clp or lower(x.bank_name)=lower(k.bank_name)))
    or exists(select from accounting_reconciliation_links where target_type='check' and target_id=p_check)
    then return jsonb_build_object('blocked','Cheque protegido, repartido, duplicado o ya conciliado. Revisa su historial.'); end if;
  allocation:=k.metadata->'allocations'->0;
  amount:=k.amount_clp;
  select i.normalized_data into original from accounting_import_rows i
    where i.id=k.source_row_id and i.batch_id=p_batch and i.id::text=allocation->>'source_row_id';
  select * into src from accounting_source_documents where entity_id=p_entity
    and id::text=allocation->>'source_document_id' and document_type='sales_invoice'
    and source_type='FACTO' and status='posted' and data_quality='validated' and currency='CLP'
    and total_clp=total_amount and total_clp>=amount for share;
  if not found or (original->>'kind'='check' and original->>'check_number'=k.check_number
      and original->>'source_status'=k.source_status and original->>'issuer_bank'=k.bank_name
      and (original->>'received_on')::date=k.received_on
      and original->>'source_document_number'=src.folio and allocation->>'source_document_number'=src.folio
      and (original->>'amount_clp')::numeric=amount and (allocation->>'amount_clp')::numeric=amount
      and amount>0 and amount=trunc(amount)
      and length(regexp_replace(upper(src.counterpart_tax_id),'[^0-9K]','','g'))>=7
      and regexp_replace(upper(src.counterpart_tax_id),'[^0-9K]','','g')=
          regexp_replace(upper(original->>'customer_tax_id'),'[^0-9K]','','g')) is not true
    then return jsonb_build_object('blocked','La factura, el RUT o el importe no coinciden con el cheque original.'); end if;

  select id into strict clients from accounting_accounts where entity_id=p_entity and classification='receivables' and active and allows_posting;
  select id into strict portfolio from accounting_accounts where entity_id=p_entity and classification='checks_portfolio' and active and allows_posting;
  select * into ar from accounting_receivables where entity_id=p_entity and source_document_id=src.id;
  if (k.receivable_id is not null and k.receivable_id is distinct from ar.id)
    or (allocation->>'receivable_id' is not null and allocation->>'receivable_id' is distinct from ar.id::text)
    or (ar.id is not null and (ar.currency='CLP' and ar.document_number=src.folio and ar.original_amount_clp=src.total_clp
        and ar.status in ('pending','overdue','partial','paid') and ar.issued_on=src.issued_on
        and regexp_replace(upper(ar.customer_tax_id),'[^0-9K]','','g')=regexp_replace(upper(src.counterpart_tax_id),'[^0-9K]','','g')) is not true)
    then return jsonb_build_object('blocked','El auxiliar de la factura requiere revisión.'); end if;
  if p_deposit is null then
    select b.id,(b.summary->>'coverage_to')::date into sales_id,cutoff from accounting_import_batches b
    where b.entity_id=p_entity and b.source_type='COLLECTIONS' and b.status in ('imported','partial')
      and b.summary->>'confirmed_at' is not null and (b.summary->>'receivables_complete')::boolean is not false
      and (b.summary->>'receivables_documents')::int>0
    order by b.summary->>'coverage_to' desc,b.created_at desc,b.id desc limit 1;
    if sales_id is null or sales_id is distinct from p_sales or cutoff is null or cutoff>today_cl
      or p_received not between src.issued_on and least(today_cl,reported,cutoff)
      or exists(select from accounting_journal_entries j where j.entity_id=p_entity and j.status='posted'
         and j.idempotency_key like 'facto-current-state:%' and j.entry_date>=src.issued_on)
      then return jsonb_build_object('blocked','Revisa el corte de Facto, la recepción efectiva y los ajustes anteriores.'); end if;
    if exists(select from accounting_receivable_allocations a where a.check_id=k.id)
      or exists(select from accounting_journal_entries j where j.entity_id=p_entity and
        (j.idempotency_key like '%'||k.id::text||'%' or (j.reference=k.check_number and exists(
          select from accounting_journal_lines l where l.entry_id=j.id and l.account_id=portfolio))))
      or exists(select from accounting_audit_events e where e.entity_id=p_entity and e.action='receipt.reviewed_batch'
         and e.new_value->>'reported_check'=k.check_number and e.new_value->>'folio'=src.folio)
      then return jsonb_build_object('blocked','El cheque ya tiene una aplicación o un asiento. No se repetirá.'); end if;
    paid:=coalesce(ar.paid_amount_clp,0);
    unpaid:=coalesce(ar.reported_balance_clp,0);
    select sum(l.debit_clp-l.credit_clp) into book from accounting_journal_entries j
      join accounting_journal_lines l on l.entry_id=j.id and l.account_id=clients
      where j.entity_id=p_entity and j.source_document_id=src.id and j.status in ('posted','reversed')
      having count(*) filter(where l.debit_clp=src.total_clp and j.entry_date=src.issued_on)=1
        and bool_and(j.status='posted' and j.currency='CLP' and j.entry_date<=cutoff);
    if book is distinct from src.total_clp-paid or book-amount<unpaid or
      (ar.reported_source_batch_id is not null and ar.reported_source_batch_id<>sales_id)
      or (ar.reported_paid_amount_clp is not null and ar.reported_paid_amount_clp<paid+amount)
      or (select coalesce(sum(a.amount_clp),0) from accounting_receivable_allocations a
          where a.receivable_id=ar.id and a.status='confirmed')<>paid
      or exists(select from accounting_import_rows i where i.batch_id=sales_id and i.normalized_data->>'document_type'='sales_invoice'
          and i.normalized_data->>'document_number'=src.folio and
          (ar.reported_source_batch_id is distinct from sales_id or (i.normalized_data->>'reported_balance_clp')::numeric is distinct from unpaid))
      then return jsonb_build_object('blocked','El mayor, el auxiliar o el saldo reportado de la factura no permiten esta aplicación.'); end if;
    book_date:=p_received;
    debit_account:=portfolio;
    credit_account:=clients;
  else
    select * into receipt from accounting_receivable_allocations where check_id=k.id and receivable_id=ar.id
      and status='confirmed' and amount_clp=amount and bank_transaction_id is null;
    if not found or k.status<>'deposited' or not exists (
      select from accounting_journal_entries j where j.entity_id=p_entity and j.id=receipt.journal_entry_id
        and j.status='posted' and j.source_document_id=src.id and j.entry_date=receipt.allocated_on
        and j.idempotency_key='facto-check-receivable:'||k.id::text||':'||ar.id::text
        and (select count(*)=2 and count(*) filter(where account_id=portfolio and debit_clp=amount)=1
             and count(*) filter(where account_id=clients and credit_clp=amount)=1
             from accounting_journal_lines where entry_id=j.id))
      then return jsonb_build_object('blocked','Falta una recepción contabilizada y vigente para este cheque inactivo.'); end if;
    select id into strict suspense from accounting_accounts where entity_id=p_entity and classification='suspense_liability' and active and allows_posting;
    select * into tx from accounting_bank_transactions t where t.entity_id=p_entity and t.id=p_deposit
      and t.bank_account_id=k.settlement_bank_account_id and t.reconciliation_status='unmatched'
      and t.currency='CLP' and t.amount_clp=k.amount_clp and t.credit=k.amount_clp and t.debit=0
      and t.transaction_date between receipt.allocated_on and today_cl
      and t.metadata->>'classification_locked' is distinct from 'true'
      and upper(t.description) ~ 'DEP[OÓ]SITO.*(DOCUMENT|CHEQUE)';
    if not found or exists(select from accounting_reconciliations where bank_transaction_id=p_deposit)
      or exists(select from accounting_receivable_allocations where bank_transaction_id=p_deposit)
      then return jsonb_build_object('blocked','Selecciona un depósito individual por el monto exacto, sin conciliaciones previas.'); end if;
    select ledger_account_id into strict bank_account from accounting_bank_accounts
      where id=tx.bank_account_id and entity_id=p_entity and active;
    select j.id into staged from accounting_journal_entries j where j.entity_id=p_entity
      and j.idempotency_key='bank-transaction:'||p_deposit::text and j.status='posted'
      and j.currency='CLP' and j.entry_date=tx.transaction_date
      and (select count(*)=2 and count(*) filter(where account_id=bank_account and debit_clp=k.amount_clp)=1
           and count(*) filter(where account_id=suspense and credit_clp=k.amount_clp)=1
           from accounting_journal_lines where entry_id=j.id);
    if staged is null then return jsonb_build_object('blocked','Falta el asiento bancario original contra la cuenta transitoria.'); end if;
    book_date:=tx.transaction_date;
    debit_account:=suspense;
    credit_account:=portfolio;
  end if;

  select id into open_period from accounting_periods where entity_id=p_entity and status='open'
    and book_date between starts_on and ends_on for share;
  if not found then return jsonb_build_object('blocked','No hay un período abierto para la fecha acreditada.'); end if;
  result:=jsonb_build_object('kind',action_name,'folio',src.folio,'number',k.check_number,'amount',amount,
    'date',book_date,'before',book,'after',book-case when p_deposit is null then amount else 0 end,
    'debit',(select code from accounting_accounts where id=debit_account),
    'credit',(select code from accounting_accounts where id=credit_account),
    'createAuxiliary',ar.id is null,'applied',false);
  fingerprint:=encode(sha256(convert_to(jsonb_build_array(p_actor,p_entity,p_batch,sales_id,open_period,
    debit_account,credit_account,k,ar,src.id,src.updated_at,receipt,tx,staged,proof,result)::text,'UTF8')),'hex');
  if p_key is null then return result||jsonb_build_object('reviewKey',fingerprint); end if;
  if p_key<>fingerprint then return jsonb_build_object('blocked','El respaldo cambió. Vuelve a revisar el cheque.'); end if;

  if p_deposit is null then
    if ar.id is null then
      insert into accounting_receivables(entity_id,source_document_id,customer_tax_id,customer_name,
        document_number,issued_on,due_on,currency,original_amount,original_amount_clp)
      values(p_entity,src.id,src.counterpart_tax_id,src.counterpart_name,src.folio,src.issued_on,src.due_on,
        'CLP',src.total_clp,src.total_clp) returning * into ar;
    end if;
    entry_key:='facto-check-receivable:'||k.id::text||':'||ar.id::text;
  else
    insert into accounting_reconciliations(entity_id,bank_transaction_id,status,confidence,matched_amount_clp,
      explanation,confirmed_by,confirmed_at)
    values(p_entity,p_deposit,'confirmed','manual',amount,proof,p_actor,now()) returning id into reconciliation;
    insert into accounting_reconciliation_links(reconciliation_id,target_type,target_id,target_reference,allocated_amount_clp)
    values(reconciliation,'check',p_check,k.check_number,amount);
    entry_key:='bank-reconciliation:'||reconciliation::text;
  end if;
  detail:=jsonb_build_object('check_id',k.id,'source_document_id',src.id,'batch_id',p_batch,'bank_transaction_id',p_deposit);
  journal:=public.accounting_create_journal_entry(jsonb_build_object(
    'entity_id',p_entity,'entry_date',book_date,'reference',coalesce(reconciliation::text,k.check_number),
    'currency','CLP','status','validated','idempotency_key',entry_key,
    'description',case when p_deposit is null then 'Recepción de cheque ' else 'Conciliación de cheque ' end
      ||k.check_number||' / Factura '||src.folio,
    'lines',jsonb_build_array(jsonb_build_object('account_id',debit_account,'debit_clp',amount,'metadata',detail),
      jsonb_build_object('account_id',credit_account,'credit_clp',amount,'metadata',detail))),p_actor);
  update accounting_journal_entries set source_document_id=case when p_deposit is null then src.id end,
    source_type=case when p_deposit is null then 'FACTO' else 'SYSTEM' end
    where id=journal and entity_id=p_entity and status='validated' and created_by=p_actor and accounting_journal_entries.period_id=open_period
    returning entry_number into strict entry_no;
  perform public.accounting_post_journal_entry(journal);
  if not exists(select from accounting_journal_entries where id=journal and status='posted')
    then raise exception 'No se comprobó el asiento'; end if;
  if p_deposit is null then
    insert into accounting_receivable_allocations(receivable_id,check_id,journal_entry_id,amount_clp,allocated_on,status,created_by)
    values(ar.id,p_check,journal,amount,book_date,'confirmed',p_actor);
    update accounting_receivables set paid_amount_clp=paid+amount,
      status=case when book=amount then 'paid' else 'partial' end,updated_at=now()
      where id=ar.id and balance_clp=book;
    if not found then raise exception 'El saldo cambió'; end if;
    update accounting_checks set receivable_id=ar.id,
      metadata=jsonb_set(metadata,'{allocations,0,receivable_id}',to_jsonb(ar.id)), updated_at=now()
      where id=k.id;
  else
    update accounting_bank_transactions set reconciliation_status='matched',updated_at=now()
      where id=p_deposit and reconciliation_status='unmatched';
    if not found then raise exception 'El movimiento cambió'; end if;
    update accounting_checks set bank_evidence_status='matched',status='collected',deposited_on=book_date,
      updated_at=now() where id=k.id;
  end if;
  insert into accounting_audit_events(entity_id,actor_id,action,entity_type,entity_id_text,new_value)
    values(p_entity,p_actor,'check.reviewed_'||action_name,'check',p_check::text,detail||jsonb_build_object(
      'receivable_id',ar.id,'reconciliation_id',reconciliation,'journal_entry_id',journal,
      'evidence',proof,'review',fingerprint,'amount',amount,'date',book_date));
  return result||jsonb_build_object('applied',true,'entryNumber',entry_no);
end;
$review$;
revoke all on function public.accounting_review_facto_check(uuid,uuid,uuid,uuid,uuid,date,uuid,text,text)
  from public,anon,authenticated;
grant execute on function public.accounting_review_facto_check(uuid,uuid,uuid,uuid,uuid,date,uuid,text,text)
  to service_role;
commit;
