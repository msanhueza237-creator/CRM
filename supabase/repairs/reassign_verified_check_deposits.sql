-- One-off service-only correction. Not a migration or an automatic matcher.
-- Bind __REVIEW_SHA256__ to SHA256(canonical backup JSONB + LF + approved plan JSONB)
-- outside the repository. Preview and apply use the same fingerprint. Retire after use.
begin;
create function public.accounting_reassign_verified_deposits(p_plan jsonb, p_apply boolean default false)
returns jsonb language plpgsql security invoker
set search_path = pg_catalog, public set timezone = 'UTC' set lock_timeout = '2s'
as $repair$
declare
  org uuid := (p_plan->>'entity')::uuid;
  cutoff date := (p_plan->>'cutoff')::date;
  original_no bigint := (p_plan->>'original')::bigint;
  items jsonb := p_plan->'items';
  snapshot jsonb;
  fingerprint text;
  bank_gl uuid;
  clients uuid;
  portfolio uuid;
  suspense uuid;
  opened uuid;
  previous accounting_journal_entries%rowtype;
  prior accounting_reconciliations%rowtype;
  link accounting_reconciliation_links%rowtype;
  k accounting_checks%rowtype;
  t accounting_bank_transactions%rowtype;
  item jsonb;
  staging uuid;
  verified integer;
  allocated numeric;
  folios text;
  undo uuid;
  recon uuid;
  posted uuid;
  detail jsonb;
  gross numeric := 0;
  total numeric := 0;
  result jsonb;
  new_ids uuid[] := '{}';
  numbers bigint[] := '{}';
  n bigint;
  reason text := 'Corrección de cruce histórico confirmada por el titular. Cartolas con depósito de documentos sin desglose individual.';
begin
  if auth.role() is distinct from 'service_role' or p_apply is null then
    raise exception 'Servicio contable requerido';
  end if;
  if not exists(select from accounting_entities where id=org and active)
    or cutoff is null or cutoff > (now() at time zone 'America/Santiago')::date
    or original_no is null or jsonb_array_length(items) is distinct from 5
    or (select count(distinct (v->>'check_id')::uuid)<>5 or count(distinct (v->>'deposit_id')::uuid)<>5
        from jsonb_array_elements(items) v)
    then raise exception 'Alcance no válido'; end if;
  if p_apply then
    lock table accounting_import_batches, accounting_import_rows, accounting_checks,
      accounting_facto_sync_leases, accounting_receivables, accounting_receivable_allocations,
      accounting_reconciliations, accounting_reconciliation_links, accounting_bank_transactions,
      accounting_journal_entries, accounting_journal_lines, accounting_bank_accounts,
      accounting_source_documents, accounting_accounts in share row exclusive mode nowait;
  end if;
  if exists(select from accounting_facto_sync_leases where entity_id=org and expires_at>now())
    then raise exception 'Sincronización en curso'; end if;
  select id into strict opened from accounting_periods where entity_id=org and status='open'
    and cutoff between starts_on and ends_on for share;

  -- Canonical backup: include every related link and allocation, not just confirmed rows.
  with pairs as (select * from jsonb_to_recordset(items) as p(check_id uuid,deposit_id uuid)),
  checks as (select k0.* from accounting_checks k0 join pairs p on p.check_id=k0.id where k0.entity_id=org),
  deposits as (select b.* from accounting_bank_transactions b join pairs p on p.deposit_id=b.id where b.entity_id=org),
  rec as (select a.* from accounting_receivable_allocations a join checks c on c.id=a.check_id),
  rc as (select r.* from accounting_reconciliations r join deposits b on b.id=r.bank_transaction_id),
  rl as (select l.* from accounting_reconciliation_links l where l.reconciliation_id in(select id from rc)
         or (l.target_type='check' and l.target_id in(select id from checks))),
  je as (select j.* from accounting_journal_entries j where j.entity_id=org and
    (j.idempotency_key in(select 'bank-transaction:'||id::text from deposits)
     or j.id in(select journal_entry_id from rec) or j.entry_number=original_no)),
  ar as (select r.* from accounting_receivables r where r.id in(select receivable_id from rec)),
  gl as (select a.code,sum(l.debit_clp-l.credit_clp) as balance from accounting_journal_entries j
    join accounting_journal_lines l on j.id=l.entry_id join accounting_accounts a on a.id=l.account_id
    where j.entity_id=org and j.status in ('posted','reversed') and j.entry_date<=cutoff
    and a.code in ('1.1.02','1.1.03','1.1.10','1.1.11','1.1.99','2.1.99') group by a.code)
  select jsonb_build_object(
    'checks',(select jsonb_agg(c order by c.id) from checks c),
    'transactions',(select jsonb_agg(b order by b.id) from deposits b),
    'receipts',(select jsonb_agg(rec order by rec.id) from rec),
    'receivables',(select jsonb_agg(ar order by ar.id) from ar),
    'reconciliations',(select jsonb_agg(rc order by rc.id) from rc),
    'links',(select jsonb_agg(rl order by rl.id) from rl),
    'entries',(select jsonb_agg(je order by je.id) from je),
    'lines',(select jsonb_agg(l order by l.id) from accounting_journal_lines l join je on je.id=l.entry_id),
    'balances',(select jsonb_object_agg(code,balance) from gl)) into snapshot;
  fingerprint := encode(sha256(convert_to(snapshot::text||chr(10)||p_plan::text,'UTF8')),'hex');
  if fingerprint is distinct from '__REVIEW_SHA256__'
    then raise exception 'Respaldo o autorización diferente; no repetir el ajuste'; end if;
  if jsonb_array_length(snapshot->'links') is distinct from 1
    or jsonb_array_length(snapshot->'reconciliations') is distinct from 1
    or jsonb_array_length(snapshot->'receipts') is distinct from 6
    or jsonb_array_length(snapshot->'entries') is distinct from 12
    or jsonb_array_length(snapshot->'lines') is distinct from 24
    then raise exception 'Hay registros fuera del cruce revisado'; end if;
  select id into strict bank_gl from accounting_accounts where entity_id=org and classification='bank_bancoestado_clp' and active;
  select id into strict clients from accounting_accounts where entity_id=org and classification='receivables' and active;
  select id into strict portfolio from accounting_accounts where entity_id=org and classification='checks_portfolio' and active and allows_posting;
  select id into strict suspense from accounting_accounts where entity_id=org and classification='suspense_liability' and active and allows_posting;

  select * into strict prior from accounting_reconciliations where entity_id=org and status='confirmed'
    and id=(snapshot#>>'{reconciliations,0,id}')::uuid;
  select * into strict link from accounting_reconciliation_links where reconciliation_id=prior.id and target_type='check'
    and allocated_amount_clp=prior.matched_amount_clp;
  select * into strict previous from accounting_journal_entries j where j.entity_id=org and j.entry_number=original_no
    and j.status='posted' and j.currency='CLP' and j.entry_date<=cutoff
    and j.idempotency_key='bank-reconciliation:'||prior.id::text and j.reversal_of is null
    and not exists(select from accounting_journal_entries where reversal_of=j.id)
    and (select count(*)=2 and count(*) filter(where account_id=suspense and debit_clp=prior.matched_amount_clp)=1
        and count(*) filter(where account_id=portfolio and credit_clp=prior.matched_amount_clp)=1
        from accounting_journal_lines where entry_id=j.id);

  for item in select value from jsonb_array_elements(items) loop
    select * into strict k from accounting_checks c where c.entity_id=org and c.id=(item->>'check_id')::uuid
      and c.check_number=item->>'number' and c.amount_clp=(item->>'amount')::numeric and c.source_status='Inactivo'
      and c.source_business_key is not null and c.amount_clp>0 and c.amount_clp=trunc(c.amount_clp)
      and c.facto_collected_on between c.received_on and cutoff
      and ((c.id=link.target_id and c.status='collected' and c.bank_evidence_status='matched'
        and c.metadata->>'matched_bank_transaction_id'=prior.bank_transaction_id::text
        and c.deposited_on=previous.entry_date and c.amount_clp=prior.matched_amount_clp)
        or (c.id<>link.target_id and c.status='deposited' and c.bank_evidence_status='pending' and c.deposited_on is null))
      and exists(select from accounting_bank_accounts b where b.id=c.settlement_bank_account_id and b.entity_id=org
        and not b.active and b.institution='BancoEstado' and b.currency='CLP' and b.ledger_account_id=bank_gl
        and b.account_number_masked='Pendiente cartola Facto'
        and not exists(select from accounting_bank_transactions where bank_account_id=b.id))
      and not exists(select from accounting_checks other where other.entity_id=org and other.id<>c.id and
        (other.source_business_key=c.source_business_key or (ltrim(other.check_number,'0')=ltrim(c.check_number,'0')
          and other.received_on=c.received_on)));
    select * into strict t from accounting_bank_transactions b where b.id=(item->>'deposit_id')::uuid and b.entity_id=org
      and b.transaction_date=(item->>'date')::date and b.operation_number=item->>'operation'
      and b.credit=(item->>'credit')::numeric and b.credit=b.amount_clp and b.currency='CLP' and b.debit=0
      and b.credit>k.amount_clp and b.credit=trunc(b.credit) and b.transaction_date<=k.facto_collected_on
      and b.metadata->>'classification_locked' is distinct from 'true'
      and b.description='DEPOSITO CON DOCUMENTOS'
      and ((b.id=prior.bank_transaction_id and b.reconciliation_status='matched' and k.id<>link.target_id
          and b.transaction_date=previous.entry_date and b.credit=prior.matched_amount_clp)
        or (b.id<>prior.bank_transaction_id and b.reconciliation_status='unmatched'))
      and exists(select from accounting_bank_accounts ba where ba.id=b.bank_account_id and ba.entity_id=org
        and ba.active and ba.institution='BancoEstado' and ba.currency='CLP' and ba.ledger_account_id=bank_gl)
      and not exists(select from accounting_receivable_allocations where bank_transaction_id=b.id)
      and exists(select from accounting_import_rows i join accounting_import_batches h on h.id=i.batch_id
        where i.id=b.source_row_id and h.id=b.import_batch_id and h.entity_id=org and h.status='imported'
        and h.source_type='BANCO_ESTADO' and i.status='imported'
        and i.normalized_data @> jsonb_build_object('transaction_date',b.transaction_date::text,'currency','CLP',
          'operation_number',b.operation_number,'description',b.description,'credit',b.credit,'debit',0));
    -- A late Facto receipt is evidence of a timing difference, not a new receipt or an earlier posting.
    if (t.transaction_date<k.received_on) is distinct from (item->>'late_receipt')::boolean
      then raise exception 'Desfase de fecha no revisado'; end if;
    select j.id into strict staging from accounting_journal_entries j where j.entity_id=org and j.status='posted'
      and j.entry_date=t.transaction_date and j.currency='CLP' and j.idempotency_key='bank-transaction:'||t.id::text
      and (select count(*)=2 and count(*) filter(where account_id=bank_gl and debit_clp=t.credit)=1
        and count(*) filter(where account_id=suspense and credit_clp=t.credit)=1
        from accounting_journal_lines where entry_id=j.id);
    -- Each allocation must tie to its own original row, invoice, receipt and posted client balance.
    select count(distinct a.id),sum(a.amount_clp),string_agg(r.document_number,',' order by r.document_number)
      into verified,allocated,folios
      from accounting_receivable_allocations a
      join accounting_receivables r on r.id=a.receivable_id and r.entity_id=org
      join accounting_source_documents s on s.id=r.source_document_id and s.entity_id=org
      join lateral jsonb_array_elements(k.metadata->'allocations') v on v->>'receivable_id'=r.id::text
      join accounting_import_rows i on i.id::text=v->>'source_row_id' and i.batch_id=k.import_batch_id
      join accounting_import_batches h on h.id=i.batch_id and h.entity_id=org
      join accounting_journal_entries j on j.id=a.journal_entry_id and j.entity_id=org
      where a.check_id=k.id and a.status='confirmed' and a.bank_transaction_id is null and a.amount_clp>0
        and a.allocated_on=k.received_on and a.allocated_on>=s.issued_on
        and r.status='paid' and r.currency='CLP' and r.balance_clp=0 and r.original_amount_clp=s.total_clp
        and r.issued_on=s.issued_on and r.document_number=s.folio and s.currency='CLP' and s.total_amount=s.total_clp
        and s.data_quality='validated' and s.status in ('posted','validated')
        and (s.source_type,s.document_type) in (('FACTO','sales_invoice'),('EXCEL','sales_opening_receivable'))
        and regexp_replace(upper(s.counterpart_tax_id),'[^0-9K]','','g')=regexp_replace(upper(r.customer_tax_id),'[^0-9K]','','g')
        and regexp_replace(upper(i.normalized_data->>'customer_tax_id'),'[^0-9K]','','g')=regexp_replace(upper(r.customer_tax_id),'[^0-9K]','','g')
        and h.source_type='CHECKS' and h.import_profile='facto_checks_banco_estado'
        and h.status in ('partial','imported') and h.error_count=0
        and i.status in ('imported','duplicate') and cardinality(i.validation_errors)=0
        and v->>'source_document_number'=s.folio and (v->>'amount_clp')::numeric=a.amount_clp
        and (i.normalized_data->>'amount_clp')::numeric=a.amount_clp
        and i.normalized_data @> jsonb_build_object('kind','check','check_number',k.check_number,'source_status',k.source_status,
          'settlement_institution','BancoEstado','issuer_bank',k.bank_name,'received_on',k.received_on::text,
          'due_on',k.facto_collected_on::text,'source_document_number',s.folio)
        and j.status='posted' and j.currency='CLP' and j.source_document_id=s.id and j.entry_date=a.allocated_on
        and j.idempotency_key='facto-check-receivable:'||k.id::text||':'||r.id::text
        and (select count(*)=2 and count(*) filter(where account_id=portfolio and debit_clp=a.amount_clp)=1
          and count(*) filter(where account_id=clients and credit_clp=a.amount_clp)=1
          from accounting_journal_lines where entry_id=j.id)
        and (select sum(l.debit_clp-l.credit_clp) from accounting_journal_entries g
          join accounting_journal_lines l on l.entry_id=g.id and l.account_id=clients
          where g.source_document_id=s.id and g.entity_id=org and g.status in ('posted','reversed'))=r.balance_clp;
    if verified<>(select count(*) from accounting_receivable_allocations where check_id=k.id)
      or verified is distinct from jsonb_array_length(k.metadata->'allocations')
      or allocated is distinct from k.amount_clp or folios is distinct from item->>'folios'
      then raise exception 'No cuadran los documentos y las recepciones'; end if;
    gross:=gross+t.credit;
    total:=total+k.amount_clp;
  end loop;
  result:=jsonb_build_object('applied',false,'count',5,'date',cutoff,'gross',gross,'amount',total,
    'unallocated',gross-total,'net',total-prior.matched_amount_clp,'reverses',original_no);
  if result is distinct from p_plan->'expected' then raise exception 'Totales no autorizados'; end if;
  if not p_apply then return result; end if;

  undo:=public.accounting_reverse_journal_entry(previous.id,cutoff,reason);
  perform set_config('app.accounting_authorized_reversal','off',true);
  select entry_number into strict n from accounting_journal_entries where id=undo and status='posted'
    and reversal_of=previous.id and period_id=opened and entry_date=cutoff;
  update accounting_reconciliations set status='reversed',updated_at=now() where id=prior.id and status='confirmed';
  if not found then raise exception 'Cruce original modificado'; end if;
  insert into accounting_audit_events(entity_id,action,entity_type,entity_id_text,reason,previous_value,new_value)
    values(org,'check.reassignment_reversed','reconciliation',prior.id::text,reason,
      jsonb_build_object('reconciliation',prior,'link',link),
      jsonb_build_object('review',fingerprint,'original',previous.id,'reversal',undo,'origin','authorized_service_repair'));
  new_ids:=array[undo];
  numbers:=array[n];

  for item in select value from jsonb_array_elements(items) loop
    select * into strict k from accounting_checks where id=(item->>'check_id')::uuid and entity_id=org;
    select * into strict t from accounting_bank_transactions where id=(item->>'deposit_id')::uuid and entity_id=org;
    select j.id into strict staging from accounting_journal_entries j where j.entity_id=org and j.status='posted'
      and j.idempotency_key='bank-transaction:'||t.id::text;
    insert into accounting_reconciliations(entity_id,bank_transaction_id,status,confidence,matched_amount_clp,explanation,confirmed_at)
      values(org,t.id,'confirmed','manual',k.amount_clp,reason||' Cheque '||k.check_number||', op. '||t.operation_number
        ||'. Remanente no asignado: '||(t.credit-k.amount_clp)::bigint||' CLP.',now()) returning id into recon;
    -- Only one live link per instrument. The original is preserved in the reversal audit.
    if k.id=link.target_id then
      update accounting_reconciliation_links set reconciliation_id=recon
        where id=link.id and reconciliation_id=prior.id and target_type='check' and target_id=k.id;
      if not found then raise exception 'Vínculo original modificado'; end if;
    else
      insert into accounting_reconciliation_links(reconciliation_id,target_type,target_id,target_reference,allocated_amount_clp)
        values(recon,'check',k.id,k.check_number,k.amount_clp);
    end if;
    detail:=item||jsonb_build_object('review',fingerprint,'bank_transaction_id',t.id,'staged',staging,
      'batch_id',k.import_batch_id,'gross_credit',t.credit,'residual',t.credit-k.amount_clp,
      'received_on',k.received_on,'posting_date',cutoff,'reversal',undo,'reconciliation_id',recon,
      'receipts',(select jsonb_agg(a.journal_entry_id order by a.id) from accounting_receivable_allocations a where a.check_id=k.id));
    posted:=public.accounting_create_journal_entry(jsonb_build_object('entity_id',org,'entry_date',cutoff,
      'reference',recon::text,'currency','CLP','status','validated','idempotency_key','bank-reconciliation:'||recon::text,
      'description','Regularización de depósito cheque '||k.check_number||' / Factura(s) '||(item->>'folios'),
      'lines',jsonb_build_array(jsonb_build_object('account_id',suspense,'debit_clp',k.amount_clp,'metadata',detail),
        jsonb_build_object('account_id',portfolio,'credit_clp',k.amount_clp,'metadata',detail))),null);
    update accounting_journal_entries set source_type='SYSTEM'
      where id=posted and entity_id=org and status='validated' and period_id=opened returning entry_number into strict n;
    perform public.accounting_post_journal_entry(posted);
    new_ids:=array_append(new_ids,posted);
    numbers:=array_append(numbers,n);
    update accounting_bank_transactions set reconciliation_status='partial',updated_at=now()
      where id=t.id and reconciliation_status=t.reconciliation_status;
    if not found then raise exception 'Abono modificado'; end if;
    update accounting_checks set status='collected',bank_evidence_status='matched',deposited_on=t.transaction_date,
      metadata=metadata||jsonb_build_object('legacy_reconciliation',recon,'transfer_replacement',false,
        'bank_match_rule','manual_verified_partial_deposit',
        'matched_bank_transaction_id',t.id,'matched_bank_transaction_date',t.transaction_date),updated_at=now()
      where id=k.id and status=k.status and bank_evidence_status=k.bank_evidence_status;
    if not found then raise exception 'Cheque modificado'; end if;
    insert into accounting_audit_events(entity_id,action,entity_type,entity_id_text,reason,previous_value,new_value)
      values(org,'check.reassigned_deposit','check',k.id::text,reason,
        jsonb_build_object('status',k.status,'deposited_on',k.deposited_on,'evidence',k.bank_evidence_status,
          'transaction_status',t.reconciliation_status,'match_rule',k.metadata->>'bank_match_rule',
          'matched_bank_transaction_id',k.metadata->>'matched_bank_transaction_id'),
        detail||jsonb_build_object('journal_entry_id',posted,'origin','authorized_service_repair'));
  end loop;
  if not exists(select from accounting_journal_entries j join accounting_journal_lines l on l.entry_id=j.id
    where j.id=any(new_ids) and j.entity_id=org and j.status='posted' and j.entry_date=cutoff and j.period_id=opened
    having count(distinct j.id)=6 and count(*)=12 and bool_and(l.account_id in (suspense,portfolio))
      and sum(l.debit_clp-l.credit_clp) filter(where l.account_id=suspense)=total-prior.matched_amount_clp
      and sum(l.credit_clp-l.debit_clp) filter(where l.account_id=portfolio)=total-prior.matched_amount_clp)
    or not exists(select from accounting_journal_entries where id=previous.id and status='reversed')
    then raise exception 'Verificación final fallida'; end if;
  return result||jsonb_build_object('applied',true,'entries',numbers);
end;
$repair$;
revoke all on function public.accounting_reassign_verified_deposits(jsonb,boolean) from public,anon,authenticated;
grant execute on function public.accounting_reassign_verified_deposits(jsonb,boolean) to service_role;
notify pgrst, 'reload schema';
commit;
