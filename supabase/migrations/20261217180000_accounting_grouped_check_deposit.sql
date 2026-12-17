begin;

-- No bank movement or sale is created here. One reconciliation links a deposit
-- to multiple instruments. A legacy allocation can only clear a proven snapshot.
create or replace function public.accounting_review_check_deposit(
  p_entity uuid, p_actor uuid, p_batch uuid, p_checks uuid[], p_deposit uuid,
  p_proof text, p_prior jsonb, p_sales uuid, p_key text
) returns jsonb language plpgsql set search_path to 'pg_catalog','public' as $$
declare
  today_cl date := (now() at time zone 'America/Santiago')::date;
  prior_id uuid := (p_prior->>'checkId')::uuid;
  manual_id uuid := (p_prior->>'manualId')::uuid;
  advance_id uuid := (p_prior->>'advanceId')::uuid;
  k accounting_checks%rowtype;
  manual accounting_checks%rowtype;
  src accounting_source_documents%rowtype;
  ar accounting_receivables%rowtype;
  receipt accounting_receivable_allocations%rowtype;
  tx accounting_bank_transactions%rowtype;
  deposit accounting_bank_transactions%rowtype;
  advance accounting_bank_transactions%rowtype;
  snap accounting_journal_entries%rowtype;
  batch accounting_import_batches%rowtype;
  clients uuid; portfolio uuid; suspense uuid; bridge uuid;
  bank_account uuid; original_entry uuid; bank_id uuid; check_id_in uuid;
  prior_ar uuid; prior_src uuid; snap_batch uuid; latest_sales uuid; recon uuid; advance_recon uuid;
  entry uuid; posting_date date; received date; cutoff date;
  before_snap numeric; after_snap numeric; covered numeric; residual numeric;
  gross numeric := 0; invoice_balance numeric;
  item jsonb; original jsonb; applied_line jsonb; prior_info jsonb;
  items jsonb := '[]'; postings jsonb := '[]'; context jsonb := '[]';
  numbers jsonb := '{}'; result jsonb; token text; journal_no bigint;
  tax_id text; mode text;
begin
  if auth.role() is distinct from 'service_role' or not exists (
    select from profiles where id=p_actor and active and role='administrador'
  ) or not exists (select from accounting_entities where id=p_entity and active)
  then raise exception 'Acceso no autorizado'; end if;
  if p_deposit is null or p_batch is null or p_proof is null or length(btrim(p_proof)) not between 8 and 240
    or coalesce(cardinality(p_checks),0) not between 2 and 20
    or (select count(distinct x) from unnest(p_checks) x)<>cardinality(p_checks)
    or (p_prior is not null and (prior_id is null or manual_id is null or advance_id is null or p_sales is null
        or not prior_id=any(p_checks) or manual_id=any(p_checks) or p_deposit=advance_id))
    or (p_prior is null and p_sales is not null)
  then return jsonb_build_object('blocked','Selección incompleta o repetida.'); end if;
  if p_key is not null then
    set local lock_timeout='2s';
    lock table accounting_import_batches, accounting_import_rows, accounting_checks,
      accounting_facto_sync_leases, accounting_receivables, accounting_receivable_allocations,
      accounting_reconciliations, accounting_reconciliation_links, accounting_bank_transactions,
      accounting_journal_entries, accounting_journal_lines in share row exclusive mode nowait;
  end if;
  if exists(select from accounting_facto_sync_leases where entity_id=p_entity and expires_at>now())
    then return jsonb_build_object('blocked','Hay una sincronización en curso.'); end if;
  select * into batch from accounting_import_batches where entity_id=p_entity and source_type='CHECKS'
    and import_profile='facto_checks_banco_estado' and status in ('partial','imported')
    order by created_at desc,id desc limit 1;
  if batch.id is distinct from p_batch or batch.status<>'imported' or batch.error_count<>0
     or batch.row_count<>(select count(*) from accounting_import_rows where batch_id=p_batch
       and status in ('imported','duplicate') and cardinality(validation_errors)=0)
    then return jsonb_build_object('blocked','Revisa el último lote de Cheques.'); end if;
  select id into strict portfolio from accounting_accounts where entity_id=p_entity and classification='checks_portfolio' and active and allows_posting;
  select id into strict clients from accounting_accounts where entity_id=p_entity and classification='receivables' and active and allows_posting;
  select id into strict suspense from accounting_accounts where entity_id=p_entity and classification='suspense_liability' and active and allows_posting;
  select id into strict bridge from accounting_accounts where entity_id=p_entity and classification='suspense_asset' and active and allows_posting;

  foreach bank_id in array array_remove(array[p_deposit,advance_id],null) loop
    select * into tx from accounting_bank_transactions where entity_id=p_entity and id=bank_id
      and reconciliation_status='unmatched' and currency='CLP' and amount_clp=credit and debit=0
      and credit>0 and credit=trunc(credit) and transaction_date<=today_cl
      and metadata->>'classification_locked' is distinct from 'true'
      and case when bank_id=p_deposit then upper(description) ~ 'DEP[OÓ]SITO.*(DOCUMENT|CHEQUE)'
        else upper(description) ~ '^(TEF|TRANSFERENCIA)' end;
    if not found or exists(select from accounting_reconciliations where bank_transaction_id=bank_id)
      or exists(select from accounting_receivable_allocations where bank_transaction_id=bank_id)
      then return jsonb_build_object('blocked','Movimiento no disponible o ya utilizado.'); end if;
    select ledger_account_id into strict bank_account from accounting_bank_accounts where entity_id=p_entity
      and id=tx.bank_account_id and active and currency='CLP'
      and (bank_id<>p_deposit or lower(replace(institution,' ',''))='bancoestado') for share;
    select j.id into original_entry from accounting_journal_entries j where j.entity_id=p_entity
      and j.idempotency_key='bank-transaction:'||bank_id and j.status='posted'
      and j.currency='CLP' and j.entry_date=tx.transaction_date
      and (select count(*)=2 and count(*) filter(where account_id=bank_account and debit_clp=tx.credit)=1
           and count(*) filter(where account_id=suspense and credit_clp=tx.credit)=1
           from accounting_journal_lines where entry_id=j.id);
    if not found then return jsonb_build_object('blocked','Falta el asiento original de banco contra la cuenta transitoria.'); end if;
    if bank_id=p_deposit then deposit:=tx; else advance:=tx; end if;
    context:=context||jsonb_build_array(tx,original_entry,bank_account);
  end loop;

  foreach check_id_in in array p_checks loop
    select * into k from accounting_checks where entity_id=p_entity and id=check_id_in and import_batch_id=p_batch
      and status='deposited' and source_status='Inactivo' and bank_evidence_status='pending'
      and settlement_bank_account_id=deposit.bank_account_id and source_business_key is not null
      and amount_clp>0 and amount_clp=trunc(amount_clp) and jsonb_array_length(metadata->'allocations')=1;
    if not found or exists(select from accounting_checks x where x.entity_id=p_entity and x.id<>k.id
         and ltrim(x.check_number,'0')=ltrim(k.check_number,'0')
         and (x.amount_clp=k.amount_clp or lower(x.bank_name)=lower(k.bank_name))
         and not (k.id is not distinct from prior_id and x.id=manual_id))
      or exists(select from accounting_reconciliation_links where target_type='check' and target_id=k.id)
      then return jsonb_build_object('blocked','Cheque duplicado, ya conciliado o fuera del informe.'); end if;
    item:=k.metadata->'allocations'->0;
    select normalized_data into original from accounting_import_rows where batch_id=p_batch and id=k.source_row_id;
    select * into src from accounting_source_documents where entity_id=p_entity and id::text=item->>'source_document_id'
      and document_type='sales_invoice' and source_type='FACTO' and data_quality='validated'
      and (status='posted' or (id is not null and k.id=prior_id and status='validated'))
      and total_amount=total_clp and total_clp>=k.amount_clp and currency='CLP' for share;
    tax_id:=regexp_replace(upper(src.counterpart_tax_id),'[^0-9K]','','g');
    select * into ar from accounting_receivables where entity_id=p_entity and id=k.receivable_id and source_document_id=src.id
      and document_number=src.folio and currency='CLP' and issued_on=src.issued_on and original_amount_clp=src.total_clp
      and status in ('partial','paid','pending','overdue')
      and regexp_replace(upper(customer_tax_id),'[^0-9K]','','g')=tax_id;
    if not found or (original->>'kind'='check' and original->>'check_number'=k.check_number
      and original->>'source_status'=k.source_status and original->>'issuer_bank'=k.bank_name
      and (original->>'received_on')::date=k.received_on and original->>'source_document_number'=src.folio
      and item->>'source_document_number'=src.folio and item->>'source_row_id'=k.source_row_id::text
      and item->>'receivable_id'=ar.id::text and (item->>'amount_clp')::numeric=k.amount_clp
      and (original->>'amount_clp')::numeric=k.amount_clp and length(tax_id)>=7
      and regexp_replace(upper(original->>'customer_tax_id'),'[^0-9K]','','g')=tax_id) is not true
      then return jsonb_build_object('blocked','Factura, RUT, monto o fila original no coinciden.'); end if;
    select sum(l.debit_clp-l.credit_clp) into invoice_balance from accounting_journal_entries j
      join accounting_journal_lines l on l.entry_id=j.id and l.account_id=clients
      where j.entity_id=p_entity and j.source_document_id=src.id and j.status in ('posted','reversed')
      having count(*) filter(where j.entry_date=src.issued_on and l.debit_clp=src.total_clp)=1
        and bool_and(j.currency='CLP' and j.status='posted');
    if invoice_balance is distinct from ar.balance_clp or ar.paid_amount_clp<>(select coalesce(sum(amount_clp),0)
      from accounting_receivable_allocations where receivable_id=ar.id and status='confirmed')
      then return jsonb_build_object('blocked','El auxiliar y el mayor de Clientes difieren.'); end if;
    if k.id is distinct from prior_id then
      select * into receipt from accounting_receivable_allocations where check_id=k.id and receivable_id=ar.id
        and status='confirmed' and bank_transaction_id is null and amount_clp=k.amount_clp;
      if not found or not exists(select from accounting_journal_entries j where j.entity_id=p_entity
        and j.id=receipt.journal_entry_id and j.source_document_id=src.id and j.status='posted' and j.currency='CLP'
        and j.entry_date=receipt.allocated_on and j.idempotency_key='facto-check-receivable:'||k.id||':'||ar.id
        and (select count(*)=2 and count(*) filter(where account_id=portfolio and debit_clp=k.amount_clp)=1
          and count(*) filter(where account_id=clients and credit_clp=k.amount_clp)=1
          from accounting_journal_lines where entry_id=j.id))
        then return jsonb_build_object('blocked','Falta la recepción contabilizada del cheque.'); end if;
      received:=receipt.allocated_on;
      context:=context||jsonb_build_array(receipt);
    else
      -- A manual record is evidence, never a second payment. Only a full
      -- reconstruction of the original cut and the latest cut permits linking it.
      select * into manual from accounting_checks where entity_id=p_entity and id=manual_id
        and import_batch_id is null and source_row_id is null and receivable_id is null
        and status='portfolio' and source_status is null and deposited_on is null and bank_evidence_status='pending'
        and check_number=k.check_number and lower(trim(bank_name))=lower(trim(k.bank_name))
        and amount_clp=k.amount_clp and due_on=k.received_on;
      if not found or exists(select from accounting_receivable_allocations where check_id in (manual_id,k.id))
        or exists(select from accounting_reconciliation_links where target_type='check' and target_id=manual_id)
        or exists(select from accounting_journal_entries j join accounting_journal_lines l on j.id=l.entry_id
          where j.entity_id=p_entity and (j.idempotency_key like '%'||k.id||'%' or j.idempotency_key like '%'||manual.id||'%'
            or l.metadata->>'check_id' in (manual.id::text,k.id::text) or (j.reference=k.check_number and l.account_id=portfolio)))
        then return jsonb_build_object('blocked','El registro manual no coincide o ya tiene aplicaciones.'); end if;
      select * into snap from accounting_journal_entries where entity_id=p_entity and status='posted' and currency='CLP'
        and idempotency_key like 'facto-current-state:%' and entry_date>=src.issued_on order by entry_date desc limit 1;
      if not found or (select count(*) from accounting_journal_entries where entity_id=p_entity
          and idempotency_key like 'facto-current-state:%' and entry_date>=src.issued_on)<>1
        or manual.received_on<snap.entry_date or advance.transaction_date>src.issued_on
        or substring(upper(advance.description) from '([0-9]{7,8}-[0-9K])') is distinct from
           (left(tax_id,-1)||'-'||right(tax_id,1))
        or ar.paid_amount_clp<>0 or ar.created_at>=snap.created_at
        then return jsonb_build_object('blocked','Valida el anticipo, su RUT y el asiento de alineación.'); end if;
      snap_batch:=split_part(snap.idempotency_key,':',2)::uuid;
      select sum(l.debit_clp-l.credit_clp) into before_snap from accounting_journal_entries j
        join accounting_journal_lines l on l.entry_id=j.id and l.account_id=clients
        where j.entity_id=p_entity and j.status in ('posted','reversed') and j.entry_date<=snap.entry_date and j.created_at<snap.created_at;
      select sum((normalized_data->>'reported_balance_clp')::numeric) into after_snap from accounting_import_rows
        where batch_id=snap_batch and normalized_data->>'direction'='sale';
      covered:=k.amount_clp+advance.credit;
      residual:=ar.original_amount_clp-covered;
      if residual<0 or before_snap-after_snap<covered or
        (split_part(snap.idempotency_key,':',3)::date=snap.entry_date and
         split_part(snap.idempotency_key,':',4)='ar-'||before_snap::bigint||'-'||after_snap::bigint) is not true
        or not exists(select from accounting_journal_lines where entry_id=snap.id and account_id=clients and credit_clp=before_snap-after_snap)
        or not exists(select from accounting_journal_lines where entry_id=snap.id and account_id=bridge and debit_clp=before_snap-after_snap)
        or not exists(select from accounting_journal_entries j join accounting_journal_lines l on l.entry_id=j.id
          where j.entity_id=p_entity and j.source_document_id=src.id and j.created_at<snap.created_at
          and j.status='posted' and j.entry_date=src.issued_on and l.account_id=clients and l.debit_clp=src.total_clp)
        or exists(select from accounting_journal_entries j join accounting_journal_lines l on l.entry_id=j.id
          where j.entity_id=p_entity and l.account_id=bridge and j.source_document_id=src.id and l.credit_clp>0)
        or (select coalesce(sum(l.credit_clp),0) from accounting_journal_lines l join accounting_journal_entries j on j.id=l.entry_id
          where j.entity_id=p_entity and l.account_id=bridge and l.metadata->>'snapshot_id'=snap.id::text)+covered>before_snap-after_snap
        then return jsonb_build_object('blocked','El asiento histórico no respalda esta reclasificación.'); end if;
      select id,(summary->>'coverage_to')::date into latest_sales,cutoff from accounting_import_batches
        where entity_id=p_entity and source_type='COLLECTIONS' and status in ('imported','partial')
        and summary->>'confirmed_at' is not null and (summary->>'receivables_complete')::boolean is not false
        and (summary->>'receivables_documents')::int>0 order by summary->>'coverage_to' desc,created_at desc,id desc limit 1;
      if cutoff is null or cutoff not between deposit.transaction_date and today_cl or ar.reported_source_batch_id is distinct from p_sales
        or ar.reported_paid_amount_clp is distinct from covered or ar.reported_balance_clp is distinct from residual
        or p_sales is distinct from latest_sales
        then return jsonb_build_object('blocked','El corte actual no respalda el saldo final de la factura.'); end if;
      if (select count(*) from accounting_import_batches b where b.id in (snap_batch,p_sales)
        and b.entity_id=p_entity and b.source_type='COLLECTIONS' and b.status='imported' and b.error_count=0
        and b.row_count=(select count(*) from accounting_import_rows where batch_id=b.id and status in ('imported','duplicate') and cardinality(validation_errors)=0)
        and (select count(*)=1 and bool_and(coalesce((i.normalized_data->>'issued_on')::date=src.issued_on
             and (i.normalized_data->>'reported_paid_clp')::numeric=covered
             and (i.normalized_data->>'reported_balance_clp')::numeric=residual
             and (i.normalized_data->>'total_clp')::numeric=src.total_clp
             and regexp_replace(upper(i.normalized_data->>'counterpart_tax_id'),'[^0-9K]','','g')=tax_id,false))
          from accounting_import_rows i where i.batch_id=b.id and i.normalized_data->>'document_type'='sales_invoice'
          and i.normalized_data->>'document_number'=src.folio))<>2
        then return jsonb_build_object('blocked','La factura no coincide en ambos informes de Facto.'); end if;
      prior_ar:=ar.id; prior_src:=src.id; received:=manual.received_on;
      prior_info:=jsonb_build_object('snapshot',snap.entry_number,'date',snap.entry_date,'advance',advance.credit,
        'advanceDate',advance.transaction_date,'received',received,'amount',k.amount_clp,
        'before',ar.balance_clp,'after',residual,'folio',src.folio,'number',k.check_number);
      context:=context||jsonb_build_array(manual,snap.id,snap_batch,p_sales,before_snap,after_snap);
      postings:=jsonb_build_array(
        jsonb_build_object('mode','advance','date',snap.entry_date,'debit',suspense,'credit',bridge,'amount',advance.credit,
          'description','Aplicación anticipo contra corte Facto / Factura '||src.folio),
        jsonb_build_object('mode','receipt','date',received,'debit',portfolio,'credit',bridge,'amount',k.amount_clp,
          'description','Recepción cheque '||k.check_number||' contra corte Facto / Factura '||src.folio));
    end if;
    if received is null or received not between src.issued_on and deposit.transaction_date
      then return jsonb_build_object('blocked','El depósito es anterior a una recepción.'); end if;
    gross:=gross+k.amount_clp;
    items:=items||jsonb_build_array(jsonb_build_object('id',k.id,'number',k.check_number,'folio',src.folio,
      'amount',k.amount_clp,'received',received,'instrument',k.received_on));
    context:=context||jsonb_build_array(k,ar,src.id,src.updated_at,original);
  end loop;
  if gross<>deposit.credit then return jsonb_build_object('blocked','La suma de cheques no coincide exactamente con el depósito.'); end if;
  postings:=postings||jsonb_build_array(jsonb_build_object('mode','deposit','date',deposit.transaction_date,
    'debit',suspense,'credit',portfolio,'amount',gross,'description','Depósito agrupado de cheques / Op. '||coalesce(deposit.operation_number,deposit.id::text)));
  for item in select value from jsonb_array_elements(postings) loop
    perform 1 from accounting_periods where entity_id=p_entity and status='open'
      and (item->>'date')::date between starts_on and ends_on for share;
    if not found then return jsonb_build_object('blocked','Un período contable no está abierto.'); end if;
  end loop;
  result:=jsonb_build_object('amount',gross,'date',deposit.transaction_date,'items',items,'prior',prior_info,'applied',false);
  token:=encode(sha256(convert_to(jsonb_build_array(p_entity,p_actor,p_batch,p_proof,result,context,postings)::text,'UTF8')),'hex');
  if p_key is null then return result||jsonb_build_object('reviewKey',token); end if;
  if p_key<>token then return jsonb_build_object('blocked','Los datos cambiaron. Repite la revisión.'); end if;

  -- All checks completed. Any subsequent failure must roll back the whole group.
  insert into accounting_reconciliations(entity_id,bank_transaction_id,status,confidence,matched_amount_clp,explanation,confirmed_by,confirmed_at)
    values(p_entity,p_deposit,'confirmed','manual',gross,p_proof,p_actor,now()) returning id into recon;
  insert into accounting_reconciliation_links(reconciliation_id,target_type,target_id,target_reference,allocated_amount_clp)
    select recon,'check',id,check_number,amount_clp from accounting_checks where entity_id=p_entity and id=any(p_checks);
  if prior_id is not null then
    insert into accounting_reconciliations(entity_id,bank_transaction_id,status,confidence,matched_amount_clp,explanation,confirmed_by,confirmed_at)
      values(p_entity,advance.id,'confirmed','manual',advance.credit,p_proof,p_actor,now()) returning id into advance_recon;
    insert into accounting_reconciliation_links(reconciliation_id,target_type,target_id,target_reference,allocated_amount_clp)
      values(advance_recon,'receivable',prior_ar,prior_info->>'folio',advance.credit);
    update accounting_checks set status='replaced',bank_evidence_status='not_required',updated_at=now(),
      metadata=coalesce(metadata,'{}')||jsonb_build_object('represented_by',prior_id,'deposit_group',recon)
      where id=manual_id and entity_id=p_entity and status='portfolio';
    if not found then raise exception 'Registro manual modificado'; end if;
  end if;
  for item in select value from jsonb_array_elements(postings) loop
    mode:=item->>'mode'; posting_date:=(item->>'date')::date;
    applied_line:=jsonb_build_object('deposit_group',recon,'bank_transaction_id',case when mode='advance' then advance_id else p_deposit end,
      'batch_id',p_batch,'checks',p_checks,'snapshot_id',case when mode<>'deposit' then snap.id end);
    entry:=public.accounting_create_journal_entry(jsonb_build_object(
      'entity_id',p_entity,'entry_date',posting_date,'currency','CLP','status','validated','description',item->>'description',
      'reference',case when mode='advance' then advance_recon else recon end,
      'idempotency_key',case mode when 'advance' then 'bank-reconciliation:'||advance_recon
        when 'receipt' then 'facto-check-receivable:'||prior_id||':'||prior_ar else 'bank-reconciliation:'||recon end,
      'lines',jsonb_build_array(
        jsonb_build_object('account_id',item->>'debit','debit_clp',item->'amount','credit_clp',0,'metadata',applied_line),
        jsonb_build_object('account_id',item->>'credit','credit_clp',item->'amount','debit_clp',0,'metadata',applied_line))),p_actor);
    update accounting_journal_entries set source_type=case when mode='receipt' then 'FACTO' else 'SYSTEM' end,
      source_document_id=case when mode<>'deposit' then prior_src end
      where id=entry and entity_id=p_entity and status='validated' and created_by=p_actor returning entry_number into strict journal_no;
    perform public.accounting_post_journal_entry(entry);
    if not exists(select from accounting_journal_entries where id=entry and status='posted') then raise exception 'Asiento no registrado'; end if;
    numbers:=numbers||jsonb_build_object(mode,journal_no);
    if mode<>'deposit' then
      insert into accounting_receivable_allocations(receivable_id,check_id,bank_transaction_id,journal_entry_id,amount_clp,allocated_on,status,created_by)
        values(prior_ar,case when mode='receipt' then prior_id end,case when mode='advance' then advance_id end,entry,
          (item->>'amount')::numeric,posting_date,'confirmed',p_actor);
    end if;
  end loop;
  if prior_id is not null then
    update accounting_receivables set paid_amount_clp=covered,status=case when residual=0 then 'paid' else 'partial' end,updated_at=now()
      where entity_id=p_entity and id=prior_ar and paid_amount_clp=0;
    if not found then raise exception 'Auxiliar modificado'; end if;
  end if;
  update accounting_bank_transactions set reconciliation_status='matched',updated_at=now()
    where entity_id=p_entity and id in (p_deposit,advance_id) and reconciliation_status='unmatched';
  update accounting_checks set status='collected',bank_evidence_status='matched',deposited_on=deposit.transaction_date,
    metadata=metadata||jsonb_build_object('deposit_group',recon,'matched_bank_transaction_id',p_deposit,
      'matched_bank_transaction_date',deposit.transaction_date,'bank_match_rule','confirmed_group_exact_total'),
    updated_at=now() where entity_id=p_entity and id=any(p_checks);
  insert into accounting_audit_events(entity_id,actor_id,action,entity_type,entity_id_text,new_value)
    values(p_entity,p_actor,'check.group_deposit','reconciliation',recon::text,result||jsonb_build_object(
      'deposit',p_deposit,'advance',advance_id,'advance_reconciliation',advance_recon,'manual',manual_id,'applied',true,
      'evidence',p_proof,'review',token,'entries',numbers,'batch',p_batch,'sales',p_sales));
  return result||jsonb_build_object('entryNumber',journal_no,'entries',numbers,'applied',true);
end;
$$;
revoke all on function public.accounting_review_check_deposit(uuid,uuid,uuid,uuid[],uuid,text,jsonb,uuid,text)
  from public,anon,authenticated;
grant execute on function public.accounting_review_check_deposit(uuid,uuid,uuid,uuid[],uuid,text,jsonb,uuid,text)
  to service_role;
commit;
