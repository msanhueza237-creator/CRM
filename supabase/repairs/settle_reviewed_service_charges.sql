-- Single-use, reviewed service purchases paid from an imported Mercado Pago statement.
-- Bind the review hash to the private backup + plan (never commit either).
-- Preview via the service, apply once, verify the ledger, then retire the routine.
begin;
create function public.accounting_settle_reviewed_service_charges(p_plan jsonb, p_apply boolean default false)
returns jsonb language plpgsql security invoker
set search_path = pg_catalog, public set timezone = 'UTC' set lock_timeout = '2s'
as $body$
declare
  org uuid := (p_plan->>'entity')::uuid;
  items jsonb := p_plan->'items';
  supplier text := p_plan->>'supplier';
  snapshot jsonb;
  review text;
  expense uuid;
  vat uuid;
  creditors uuid;
  processor uuid;
  doc accounting_source_documents%rowtype;
  due accounting_payables%rowtype;
  tx accounting_bank_transactions%rowtype;
  proposal accounting_journal_entries%rowtype;
  item jsonb;
  charge jsonb;
  period_id_checked uuid;
  matching uuid;
  purchase uuid;
  paid uuid;
  amount numeric;
  allocated numeric;
  gross numeric := 0;
  credit numeric := 0;
  ids uuid[] := '{}';
  receipts uuid[] := '{}';
  result jsonb;
  details jsonb;
  reason text := 'Cruce autorizado de factura de servicios con cargos existentes de Mercado Pago';
begin
  if auth.role() is distinct from 'service_role' or p_apply is null then
    raise exception 'Servicio contable requerido';
  end if;
  if jsonb_array_length(items) is distinct from 3 or supplier is null
    or not exists(select from accounting_entities where id=org and active and
      replace(tax_id,'.','')=p_plan->>'buyer')
    or (select count(distinct i->>'id')<>3 or count(distinct i->>'folio')<>3
        from jsonb_array_elements(items) i)
    or (select count(*)<>4 or count(distinct b->>'id')<>4 or count(distinct b->>'operation')<>4
        from jsonb_array_elements(items) i cross join lateral jsonb_array_elements(i->'charges') b)
    then raise exception 'Plan fuera de alcance'; end if;
  if p_apply then
    lock table accounting_facto_sync_leases, accounting_periods, accounting_vat_months,
      accounting_source_documents, accounting_accounts, accounting_payables,
      accounting_import_batches, accounting_import_rows, accounting_bank_accounts,
      accounting_bank_transactions, accounting_reconciliations, accounting_reconciliation_links,
      accounting_payable_allocations, accounting_receivable_allocations,
      accounting_journal_entries, accounting_journal_lines in share row exclusive mode nowait;
  end if;
  if exists(select from accounting_facto_sync_leases where entity_id=org and expires_at>now())
    then raise exception 'Sincronizacion activa'; end if;

  -- Begin canonical snapshot. Payloads and original statements are immutable inputs.
  with request as (select p_plan plan),
  invoices as (select i.* from request cross join lateral jsonb_to_recordset(plan->'items')
    as i(id uuid, draft bigint, charges jsonb)),
  charges as (select c.id from invoices i cross join lateral jsonb_to_recordset(i.charges) as c(id uuid)),
  drafts as (select j.* from accounting_journal_entries j join invoices i on j.entry_number=i.draft
    where j.entity_id=(select (plan->>'entity')::uuid from request))
  select jsonb_build_object(
    'documents',(select jsonb_agg((to_jsonb(d)-'raw_payload')||jsonb_build_object(
      'source_hash',encode(sha256(convert_to(d.raw_payload::text,'UTF8')),'hex')) order by d.id)
      from accounting_source_documents d join invoices i on d.id=i.id),
    'payables',(select jsonb_agg(to_jsonb(p) order by p.id) from accounting_payables p join invoices i on p.source_document_id=i.id),
    'drafts',(select jsonb_agg(to_jsonb(j) order by j.id) from drafts j),
    'lines',(select jsonb_agg(to_jsonb(l) order by l.id) from accounting_journal_lines l join drafts j on j.id=l.entry_id),
    'movements',(select jsonb_agg(to_jsonb(t) order by t.id) from accounting_bank_transactions t join charges c on c.id=t.id),
    'allocations',(select jsonb_agg(to_jsonb(a) order by a.id) from accounting_payable_allocations a
      where a.bank_transaction_id in (select id from charges) or a.payable_id in
      (select p.id from accounting_payables p join invoices i on p.source_document_id=i.id)),
    'matches',(select jsonb_agg(to_jsonb(r) order by r.id) from accounting_reconciliations r join charges c on c.id=r.bank_transaction_id)
  ) into snapshot;
  -- End canonical snapshot.
  review:=encode(sha256(convert_to(snapshot::text||chr(10)||p_plan::text,'UTF8')),'hex');
  if review is distinct from '__REVIEW_SHA256__' then raise exception 'Respaldo o plan modificado'; end if;

  select id into strict expense from accounting_accounts where entity_id=org and code='6.1.01'
    and classification='operating_expenses' and active and allows_posting;
  select id into strict vat from accounting_accounts where entity_id=org and code='1.1.30'
    and classification='vat_credit' and active and allows_posting;
  select id into strict creditors from accounting_accounts where entity_id=org and code='2.1.01'
    and classification='payables' and active and allows_posting;
  select id into strict processor from accounting_accounts where entity_id=org and code='1.1.04'
    and classification='payment_processor' and active and allows_posting;

  for item in select value from jsonb_array_elements(items) loop
    select * into strict doc from accounting_source_documents where id=(item->>'id')::uuid
      and entity_id=org and source_type='FACTO' and document_type='purchase_invoice'
      and status='validated' and data_quality='validated' and currency='CLP' and exchange_rate=1
      and counterpart_tax_id=supplier and folio=item->>'folio' and issued_on=(item->>'date')::date
      and raw_payload->>'issuer_tax_id_code'=supplier and raw_payload->>'receiver_tax_id_code'=p_plan->>'buyer'
      and raw_payload->>'document_number'=folio and raw_payload->>'received_issued_flag'='0'
      and raw_payload->>'document_status'='1' and raw_payload#>>'{details,0,line_description}'=p_plan->>'concept'
      and not jsonb_path_exists(raw_payload,'$.**.taxbureau_validation_status ? (@ == "5" || @ == 5)')
      and net_amount=(item->>'net')::numeric and tax_amount=(item->>'vat')::numeric
      and net_amount>0 and tax_amount>0 and exempt_amount=0 and total_clp=net_amount+tax_amount
      and total_amount=total_clp and total_clp=(item->>'gross')::numeric;
    select p.id into strict period_id_checked from accounting_periods p join accounting_vat_months m
      on m.entity_id=p.entity_id and m.period=p.starts_on and m.entry_id is null
      and m.form->>'folio'=item->>'form' and m.version=(item->>'version')::integer
      where p.entity_id=org and doc.issued_on between p.starts_on and p.ends_on and p.status='open';
    if exists(select from accounting_source_documents d where d.entity_id=org and d.counterpart_tax_id=supplier
      and d.id<>doc.id and ((d.folio=doc.folio and d.document_type=doc.document_type)
        or (d.document_type='purchase_credit_note' and d.issued_on>=doc.issued_on)))
      or exists(select from accounting_journal_entries j where j.entity_id=org
        and (j.source_document_id=doc.id or j.idempotency_key='facto-document:'||doc.id
        or (j.entry_number is distinct from (item->>'draft')::bigint and
          (j.reference=doc.folio or j.description ~ ('\m'||doc.folio||'\M') or j.reference like '%-'||doc.folio))))
      or exists(select from accounting_reconciliation_links where target_type='source_document' and target_id=doc.id)
      then raise exception 'Compra duplicada, abonada o con nota'; end if;

    purchase:=null;
    due:=null;
    if item->>'draft' is not null then
      select * into strict due from accounting_payables where entity_id=org and source_document_id=doc.id
        and id=(item->>'payable')::uuid and supplier_tax_id=supplier and document_number=doc.folio
        and issued_on=doc.issued_on and currency='CLP' and original_amount_clp=doc.total_clp and status='paid'
        and paid_amount_clp=0 and balance_clp=doc.total_clp and reported_balance_clp=0
        and reported_paid_amount_clp=doc.total_clp and reported_source_batch_id is not null;
      if exists(select from accounting_payable_allocations where payable_id=due.id)
        or exists(select from accounting_reconciliation_links where target_type='payable' and target_id=due.id)
        then raise exception 'Proveedor ya conciliado'; end if;
      select * into strict proposal from accounting_journal_entries where entity_id=org
        and entry_number=(item->>'draft')::bigint and reference=item->>'draftRef' and entry_date=doc.issued_on
        and source_type='MANUAL' and source_document_id is null and status='pending_review'
        and currency='CLP' and exchange_rate=1 and period_id=period_id_checked and reversal_of is null;
      purchase:=proposal.id;
      if not exists(select from accounting_journal_lines where entry_id=purchase having count(*)=3
        and bool_and(currency='CLP' and exchange_rate=1)
        and count(*) filter(where account_id=expense and debit_clp=doc.net_amount)=1
        and count(*) filter(where account_id=vat and debit_clp=doc.tax_amount)=1
        and count(*) filter(where account_id=creditors and credit_clp=doc.total_clp)=1)
        then raise exception 'Borrador no coincide'; end if;
    elsif exists(select from accounting_payables where source_document_id=doc.id)
      or item->>'payable' is not null then raise exception 'Proveedor no previsto';
    end if;

    if p_apply then
      if purchase is null then
        purchase:=public.accounting_create_journal_entry(jsonb_build_object('entity_id',org,'entry_date',doc.issued_on,
          'description',reason,'reference',doc.folio,'currency','CLP','status','validated',
          'idempotency_key','facto-document:'||doc.id,
          'lines',jsonb_build_array(jsonb_build_object('account_id',expense,'debit_clp',doc.net_amount),
            jsonb_build_object('account_id',vat,'debit_clp',doc.tax_amount),
            jsonb_build_object('account_id',creditors,'credit_clp',doc.total_clp))),null);
      end if;
      update accounting_journal_entries set source_document_id=doc.id,source_type='FACTO',
        idempotency_key='facto-document:'||doc.id,reference=doc.folio,
        description=reason||' / '||doc.counterpart_name||' / '||doc.folio,updated_at=now()
        where id=purchase and entity_id=org and source_document_id is null and status in ('validated','pending_review');
      if not found then raise exception 'Compra modificada'; end if;
      perform public.accounting_post_journal_entry(purchase);
      ids:=array_append(ids,purchase);
    end if;

    allocated:=0;
    for charge in select value from jsonb_array_elements(item->'charges') loop
      select t.* into strict tx from accounting_bank_transactions t
        join accounting_bank_accounts b on b.id=t.bank_account_id and b.entity_id=t.entity_id
          and b.active and b.institution='Mercado Pago' and b.ledger_account_id=processor and b.currency='CLP'
        join accounting_import_batches a on a.id=t.import_batch_id and a.entity_id=t.entity_id
          and a.source_type='MERCADO_PAGO' and a.import_profile='MERCADO_PAGO_RELEASE_V1'
          and a.status in ('partial','imported') and a.error_count=0 and a.summary->>'confirmed_at' is not null
          and a.file_hash=t.metadata->>'evidence_sha256'
        join accounting_import_rows r on r.batch_id=a.id and r.row_number::text=t.metadata->>'source_row'
          and r.status='imported' and r.normalized_data->>'decision'='new'
          and r.normalized_data->>'sourceId'=t.operation_number and r.normalized_data->>'date'=t.transaction_date::text
          and r.normalized_data->>'eventKey'=t.metadata->>'mercado_pago_event_key'
          and (r.normalized_data->>'amount')::numeric=t.amount_clp
        where t.entity_id=org and t.id=(charge->>'id')::uuid and t.operation_number=charge->>'operation'
          and t.transaction_date=(charge->>'date')::date and t.transaction_date>=doc.issued_on
          and t.transaction_date<=timezone('America/Santiago',now())::date
          and date_trunc('month',t.transaction_date)=date_trunc('month',doc.issued_on)
          and t.reconciliation_status='unmatched' and t.currency='CLP' and t.exchange_rate=1
          and t.credit=0 and t.debit>0 and t.amount=t.amount_clp and t.debit=-t.amount_clp
          and t.debit=(charge->>'amount')::numeric and t.metadata->>'mercado_pago_description'='payment'
          and (t.metadata->>'classification_locked')::boolean is not true;
      if exists(select from accounting_reconciliations where bank_transaction_id=tx.id)
        or exists(select from accounting_payable_allocations where bank_transaction_id=tx.id)
        or exists(select from accounting_receivable_allocations where bank_transaction_id=tx.id)
        or exists(select from accounting_bank_transactions t join accounting_bank_accounts b on b.id=t.bank_account_id
          where t.entity_id=org and t.id<>tx.id and b.ledger_account_id=processor
          and (t.operation_number=tx.operation_number or t.metadata->>'mercado_pago_event_key'=tx.metadata->>'mercado_pago_event_key'))
        or exists(select from accounting_journal_entries j where j.entity_id=org and
          (j.reference=tx.operation_number
           -- Only the exact, already verified draft can mention its own proposed charges.
           or (j.id is distinct from purchase and position(tx.operation_number in j.description)>0)
           or position(tx.id::text in j.idempotency_key)>0))
        or exists(select from accounting_journal_entries j join accounting_journal_lines l on l.entry_id=j.id
          where j.entity_id=org and j.entry_date=tx.transaction_date and l.account_id=processor and l.credit_clp=tx.debit)
        then raise exception 'Cargo duplicado, imputado o con asiento previo'; end if;

      amount:=tx.debit;
      allocated:=allocated+amount;
      if not p_apply then continue; end if;
      insert into accounting_reconciliations(entity_id,bank_transaction_id,status,confidence,
        matched_amount_clp,explanation,confirmed_at)
        values(org,tx.id,'confirmed','manual',amount,reason||' / '||doc.folio,now()) returning id into matching;
      insert into accounting_reconciliation_links(reconciliation_id,target_type,target_id,target_reference,allocated_amount_clp)
        values(matching,case when due.id is null then 'source_document' else 'payable' end,coalesce(due.id,doc.id),doc.folio,amount);
      details:=jsonb_build_object('review',review,'invoice',doc.id,'purchase_entry',purchase,
        'bank_transaction_id',tx.id,'reconciliation',matching,'origin','authorized_service_repair');
      paid:=public.accounting_create_journal_entry(jsonb_build_object('entity_id',org,'entry_date',tx.transaction_date,
        'reference',tx.operation_number,'currency','CLP','status','validated','description',reason||' / '||doc.folio,
        'idempotency_key','bank-reconciliation:'||matching,
        'lines',jsonb_build_array(jsonb_build_object('account_id',creditors,'debit_clp',amount,'metadata',details),
          jsonb_build_object('account_id',processor,'credit_clp',amount,'metadata',details))),null);
      update accounting_journal_entries set source_type='SYSTEM' where id=paid and entity_id=org and status='validated';
      if not found then raise exception 'Pago modificado'; end if;
      perform public.accounting_post_journal_entry(paid);
      ids:=array_append(ids,paid);
      receipts:=array_append(receipts,matching);
      if due.id is not null then
        insert into accounting_payable_allocations(payable_id,bank_transaction_id,journal_entry_id,amount_clp,allocated_on,status)
          values(due.id,tx.id,paid,amount,tx.transaction_date,'confirmed');
      end if;
      update accounting_bank_transactions set reconciliation_status='matched',updated_at=now()
        where id=tx.id and reconciliation_status='unmatched';
      if not found then raise exception 'Movimiento modificado'; end if;
      insert into accounting_audit_events(entity_id,action,entity_type,entity_id_text,reason,previous_value,new_value)
        values(org,'reconciliation.confirmed','bank_transaction',tx.id::text,reason,
          jsonb_build_object('status',tx.reconciliation_status),details||jsonb_build_object('journal_entry_id',paid,'amount',amount));
    end loop;
    if allocated<>doc.total_clp then raise exception 'Monto no cubierto exactamente'; end if;
    gross:=gross+allocated;
    credit:=credit+doc.tax_amount;
    if p_apply then
      if due.id is not null then
        update accounting_payables set paid_amount_clp=allocated,updated_at=now()
          where id=due.id and paid_amount_clp=0 and status='paid' and reported_balance_clp=0
          returning * into strict due;
        if due.balance_clp<>0 then raise exception 'Deuda residual'; end if;
      end if;
      if not exists(select from accounting_source_documents where id=doc.id and status='posted')
        then raise exception 'Documento no contabilizado'; end if;
      insert into accounting_audit_events(entity_id,action,entity_type,entity_id_text,reason,previous_value,new_value)
        values(org,'purchase.service_settled','source_document',doc.id::text,reason,
          jsonb_build_object('status',doc.status,'draft',item->>'draft','draft_reference',item->>'draftRef'),
          jsonb_build_object('review',review,'entry',purchase,'amount',allocated,'vat',doc.tax_amount,
            'payable',due.id,'origin','authorized_service_repair'));
    end if;
  end loop;
  if gross is distinct from (p_plan->>'total')::numeric or credit is distinct from (p_plan->>'tax')::numeric
    then raise exception 'Totales distintos de los revisados'; end if;
  result:=jsonb_build_object('applied',p_apply,'review',review,'gross',gross,'expense',gross-credit,'vat',credit);
  if not p_apply then return result; end if;
  if not exists(select from accounting_journal_entries j join accounting_journal_lines l on l.entry_id=j.id
    where j.id=any(ids) and j.entity_id=org and j.status='posted'
    having count(distinct j.id)=7 and count(*)=17 and bool_and(l.account_id in (expense,vat,creditors,processor))
      and sum(l.debit_clp-l.credit_clp) filter(where l.account_id=expense)=gross-credit
      and sum(l.debit_clp-l.credit_clp) filter(where l.account_id=vat)=credit
      and sum(l.debit_clp-l.credit_clp) filter(where l.account_id=creditors)=0
      and sum(l.credit_clp-l.debit_clp) filter(where l.account_id=processor)=gross)
    or not exists(select from accounting_reconciliations r join accounting_reconciliation_links k on k.reconciliation_id=r.id
      where r.id=any(receipts) and r.status='confirmed' having count(distinct r.bank_transaction_id)=4
        and count(*)=4 and sum(k.allocated_amount_clp)=gross)
    then raise exception 'Fallo de verificacion final'; end if;
  return result||jsonb_build_object('entries',(select jsonb_agg(entry_number order by entry_number)
    from accounting_journal_entries where id=any(ids)));
end;
$body$;
revoke all on function public.accounting_settle_reviewed_service_charges(jsonb,boolean) from public,anon,authenticated;
grant execute on function public.accounting_settle_reviewed_service_charges(jsonb,boolean) to service_role;
notify pgrst, 'reload schema';
commit;
