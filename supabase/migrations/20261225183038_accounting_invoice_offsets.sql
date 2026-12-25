-- Non-cash offsets. A bank payment still requires a bank; a cheque still
-- requires its instrument. The only new alternative is a paired journal.
begin;
set local lock_timeout = '3s';
create table public.accounting_invoice_offsets (
  entry_id uuid primary key references public.accounting_journal_entries(id),
  entity_id uuid not null references public.accounting_entities(id),
  receivable_id uuid not null references public.accounting_receivables(id),
  payable_id uuid not null references public.accounting_payables(id),
  amount_clp numeric not null check(amount_clp>0 and amount_clp=trunc(amount_clp)),
  effective_on date not null,
  reversed boolean not null default false
);
create unique index accounting_offset_ar on public.accounting_invoice_offsets(receivable_id) where not reversed;
create unique index accounting_offset_ap on public.accounting_invoice_offsets(payable_id) where not reversed;
alter table public.accounting_invoice_offsets enable row level security;
revoke all on public.accounting_invoice_offsets from public, anon, authenticated;
grant select on public.accounting_invoice_offsets to authenticated;
create policy offset_read on public.accounting_invoice_offsets for select to authenticated
  using (public.accounting_has_permission('accounting.dashboard.view'));

alter table public.accounting_receivable_allocations
  add column offset_entry_id uuid unique references public.accounting_invoice_offsets(entry_id),
  drop constraint accounting_receivable_allocations_check,
  add constraint accounting_receivable_allocations_check check (
    (offset_entry_id is null and (check_id is not null or bank_transaction_id is not null))
    or (offset_entry_id is not null and journal_entry_id is not distinct from offset_entry_id
      and check_id is null and bank_transaction_id is null));
alter table public.accounting_payable_allocations
  add column offset_entry_id uuid unique references public.accounting_invoice_offsets(entry_id),
  drop constraint accounting_payable_allocations_bank_transaction_id_check,
  add constraint accounting_payable_allocations_bank_transaction_id_check check (
    (offset_entry_id is null and bank_transaction_id is not null)
    or (offset_entry_id is not null and journal_entry_id is not distinct from offset_entry_id
      and bank_transaction_id is null));

-- Keep reversal in the existing journal workflow. Refuse to unwind one
-- underlying invoice independently while the paired application is active.
create function public.accounting_offset_reversal() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $fn$
declare
  o public.accounting_invoice_offsets%rowtype;
begin
  if old.source_document_id is not null and exists(
    select from public.accounting_invoice_offsets x
    join public.accounting_receivables r on r.id=x.receivable_id
    join public.accounting_payables p on p.id=x.payable_id
    where not x.reversed and old.source_document_id in (r.source_document_id,p.source_document_id))
  then raise exception 'Revierte primero la compensación de la factura.'; end if;
  select * into o from public.accounting_invoice_offsets where entry_id=old.id and not reversed for update;
  if not found then return new; end if;
  if not exists(select from public.accounting_journal_entries where reversal_of=old.id and status='posted'
      and entity_id=o.entity_id and entry_date>=o.effective_on)
    or (auth.role() is distinct from 'service_role' and not exists(select from public.profiles
      where id=auth.uid() and active and role='administrador' and public.accounting_has_permission('accounting.reconcile')))
  then raise exception 'Revisa la fecha y los permisos de la reversa.'; end if;
  update public.accounting_receivable_allocations set status='reversed'
    where offset_entry_id=o.entry_id and status='confirmed' and receivable_id=o.receivable_id and amount_clp=o.amount_clp;
  if not found then raise exception 'Revisar aplicación de cliente'; end if;
  update public.accounting_payable_allocations set status='reversed'
    where offset_entry_id=o.entry_id and status='confirmed' and payable_id=o.payable_id and amount_clp=o.amount_clp;
  if not found then raise exception 'Revisar aplicación de proveedor'; end if;
  update public.accounting_receivables set paid_amount_clp=paid_amount_clp-o.amount_clp,
    status=case when paid_amount_clp>o.amount_clp then 'partial' else 'pending' end,updated_at=now()
    where id=o.receivable_id and entity_id=o.entity_id and paid_amount_clp=original_amount_clp and status<>'voided';
  if not found then raise exception 'El saldo de cliente cambió'; end if;
  update public.accounting_payables set paid_amount_clp=paid_amount_clp-o.amount_clp,
    status=case when paid_amount_clp>o.amount_clp then 'partial' else 'pending' end,updated_at=now()
    where id=o.payable_id and entity_id=o.entity_id and paid_amount_clp=original_amount_clp and status<>'voided';
  if not found then raise exception 'El saldo de proveedor cambió'; end if;
  update public.accounting_invoice_offsets set reversed=true where entry_id=o.entry_id;
  return new;
end $fn$;
revoke all on function public.accounting_offset_reversal() from public,anon,authenticated;
create trigger accounting_reverse_offset after update of status on public.accounting_journal_entries
  for each row when (old.status='posted' and new.status='reversed') execute function public.accounting_offset_reversal();

-- The actor is always the current Supabase user. Neither amounts nor account
-- IDs, dates of issue or invoice identities are accepted from the browser.
create function public.accounting_invoice_offset(
  p_entity uuid, p_receivable uuid, p_payable uuid, p_date date,
  p_proof text, p_vat text, p_confirm boolean, p_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $fn$
declare
  actor uuid:=auth.uid();
  ar public.accounting_receivables%rowtype;
  ap public.accounting_payables%rowtype;
  sale public.accounting_source_documents%rowtype;
  purchase public.accounting_source_documents%rowtype;
  batch uuid;
  rut text;
  amount numeric;
  clients uuid;
  suppliers uuid;
  asset uuid;
  vat uuid;
  asset_purchase boolean;
  net numeric;
  tax numeric;
  j uuid;
  pj uuid;
  num bigint;
  pnum bigint;
  result jsonb;
  fingerprint text;
  detail jsonb;
  proof text:=btrim(p_proof);
  vat_proof text:=btrim(coalesce(p_vat,''));
begin
  if auth.role() is distinct from 'authenticated'
    or not exists(select from public.profiles where id=actor and active and role='administrador')
    or not exists(select from public.accounting_entities where id=p_entity and active)
    or not (public.accounting_has_permission('accounting.entry.create')
        and public.accounting_has_permission('accounting.entry.post')
        and public.accounting_has_permission('accounting.reconcile'))
  then raise exception 'Solo administración puede compensar documentos.'; end if;
  if p_confirm is null or p_confirm<>(p_key is not null) or proof is null or length(proof) not between 12 and 240
    or length(vat_proof)>240 or p_date is null or p_date>(now() at time zone 'America/Santiago')::date
  then raise exception 'Revisa el acuerdo, la fecha y la confirmación.'; end if;

  if p_confirm then
    set local lock_timeout='2s';
    lock table public.accounting_facto_sync_leases, public.accounting_import_batches,
      public.accounting_source_documents, public.accounting_receivables, public.accounting_payables,
      public.accounting_receivable_allocations, public.accounting_payable_allocations,
      public.accounting_journal_entries, public.accounting_journal_lines
      in share row exclusive mode nowait;
  end if;
  if exists(select from public.accounting_facto_sync_leases where entity_id=p_entity and expires_at>now())
  then raise exception 'Hay una sincronización de Facto en curso.'; end if;
  select * into strict ar from public.accounting_receivables where id=p_receivable and entity_id=p_entity;
  select * into strict ap from public.accounting_payables where id=p_payable and entity_id=p_entity;
  select * into strict sale from public.accounting_source_documents where id=ar.source_document_id and entity_id=p_entity;
  select * into strict purchase from public.accounting_source_documents where id=ap.source_document_id and entity_id=p_entity;
  rut:=regexp_replace(upper(ar.customer_tax_id),'[^0-9K]','','g');
  amount:=ar.balance_clp;
  asset_purchase:=purchase.status='validated';
  select id into batch from public.accounting_import_batches where entity_id=p_entity and
    import_profile='facto_unpaid_documents' and status in ('imported','partial')
    order by created_at desc,id desc limit 1;
  if not exists(select from public.accounting_import_batches where id=batch and status='imported'
      and error_count=0 and summary->>'receivables_complete'='true' and summary->>'payables_complete'='true')
    or (batch=ar.reported_source_batch_id and batch=ap.reported_source_batch_id
      and amount=ar.reported_balance_clp and amount=ap.reported_balance_clp) is not true
  then raise exception 'Los dos saldos deben coincidir con el último corte completo de Facto.'; end if;
  if (rut ~ '^[0-9]{7,8}[0-9K]$' and rut=regexp_replace(upper(ap.supplier_tax_id),'[^0-9K]','','g')
    and rut=regexp_replace(upper(sale.counterpart_tax_id),'[^0-9K]','','g')
    and rut=regexp_replace(upper(purchase.counterpart_tax_id),'[^0-9K]','','g')
    and ar.currency='CLP' and ap.currency='CLP' and sale.currency='CLP' and purchase.currency='CLP'
    and sale.source_type='FACTO' and purchase.source_type='FACTO'
    and sale.status='posted' and purchase.status in ('posted','validated')
    and sale.document_type='sales_invoice' and purchase.document_type='purchase_invoice'
    and sale.data_quality='validated' and purchase.data_quality='validated'
    and sale.folio=ar.document_number and purchase.folio=ap.document_number
    and sale.issued_on=ar.issued_on and purchase.issued_on=ap.issued_on
    and sale.total_clp=ar.original_amount_clp and purchase.total_clp=ap.original_amount_clp
    and sale.total_amount=sale.total_clp and purchase.total_amount=purchase.total_clp
    and sale.raw_payload->>'received_issued_flag'='1' and purchase.raw_payload->>'received_issued_flag'='0'
    and sale.raw_payload->>'document_type_taxbureau'='33' and purchase.raw_payload->>'document_type_taxbureau'='33'
    and sale.raw_payload->>'document_status'='1' and purchase.raw_payload->>'document_status'='1'
    and ar.status in ('pending','partial','overdue') and ap.status in ('pending','partial','overdue')
    and amount>0 and amount=trunc(amount) and amount=ap.balance_clp
    and p_date>=greatest(ar.issued_on,ap.issued_on)) is not true
    or exists(select from public.accounting_source_documents s where s.entity_id=p_entity and
       regexp_replace(upper(s.counterpart_tax_id),'[^0-9K]','','g')=rut and
       ((s.document_type in ('sales_credit_note','purchase_credit_note') and s.issued_on>=least(ar.issued_on,ap.issued_on))
         or (s.id not in (sale.id,purchase.id) and (s.document_type,s.folio) in
            ((sale.document_type,sale.folio),(purchase.document_type,purchase.folio)))))
    or exists(select from public.accounting_source_documents s where s.id in (sale.id,purchase.id)
      and ('5' in (s.raw_payload->>'taxbureau_validation_status',s.raw_payload#>>'{header,taxbureau_validation_status}')))
  then raise exception 'Revisa RUT, vigencia, notas de crédito, moneda, fecha y saldos de las dos facturas.'; end if;
  if not exists(select from public.accounting_periods where entity_id=p_entity and status='open'
      and p_date between starts_on and ends_on for share)
  then raise exception 'Período de compensación cerrado.'; end if;
  select id into strict clients from public.accounting_accounts where entity_id=p_entity and active and allows_posting and classification='receivables';
  select id into strict suppliers from public.accounting_accounts where entity_id=p_entity and active and allows_posting and classification='payables';
  if exists(select from public.accounting_journal_entries e where e.entity_id=p_entity
       and e.source_document_id in (sale.id,purchase.id) and (e.status<>'posted' or e.entry_date>p_date or e.currency<>'CLP'))
    or (select sum(l.debit_clp-l.credit_clp) from public.accounting_journal_entries e
          join public.accounting_journal_lines l on e.id=l.entry_id
          where e.entity_id=p_entity and e.source_document_id=sale.id and l.account_id=clients
          having count(*) filter(where l.debit_clp=sale.total_clp and e.entry_date=sale.issued_on)=1) is distinct from amount
    or (select coalesce(sum(amount_clp),0) from public.accounting_receivable_allocations
        where receivable_id=ar.id and status='confirmed')<>ar.paid_amount_clp
    or (select coalesce(sum(amount_clp),0) from public.accounting_payable_allocations
        where payable_id=ap.id and status='confirmed')<>ap.paid_amount_clp
    or exists(select from public.accounting_receivable_allocations where receivable_id=ar.id and status='proposed')
    or exists(select from public.accounting_payable_allocations where payable_id=ap.id and status='proposed')
    or exists(select from public.accounting_invoice_offsets where not reversed and
      (receivable_id=ar.id or payable_id=ap.id))
  then raise exception 'El mayor o las aplicaciones anteriores no coinciden con los auxiliares.'; end if;

  net:=purchase.net_amount;
  tax:=purchase.tax_amount;
  if asset_purchase then
    if length(vat_proof)<12 or rut='970180001' or ap.paid_amount_clp<>0
      or (net>0 and tax>0 and net=trunc(net) and tax=round(net*0.19)
        and purchase.exempt_amount=0 and net+tax=amount) is not true
      or not exists(select from public.accounting_periods where entity_id=p_entity and status='open'
        and purchase.issued_on between starts_on and ends_on for share)
      or exists(select from public.accounting_journal_entries e where e.entity_id=p_entity
        and (e.source_document_id=purchase.id or e.idempotency_key='facto-document:'||purchase.id
          or (e.entry_date=purchase.issued_on and (e.reference=purchase.folio or
            exists(select from public.accounting_journal_lines l
              join public.accounting_accounts a on a.id=l.account_id where l.entry_id=e.id and
              ((l.credit_clp=amount and l.account_id=suppliers)
                or (l.debit_clp=tax and a.classification='vat_credit')
                or (l.debit_clp=net and a.classification='fixed_assets_hvac')))))))
    then raise exception 'Revisa el respaldo del IVA, la compra de equipo y la ausencia de contabilización previa.'; end if;
    select id into strict asset from public.accounting_accounts where entity_id=p_entity and active and allows_posting
       and account_type='asset' and classification='fixed_assets_hvac';
    select id into strict vat from public.accounting_accounts where entity_id=p_entity and active and allows_posting
       and account_type='asset' and classification='vat_credit';
  elsif (select sum(l.credit_clp-l.debit_clp) from public.accounting_journal_entries e
         join public.accounting_journal_lines l on l.entry_id=e.id
         where e.entity_id=p_entity and e.source_document_id=purchase.id and l.account_id=suppliers
         having count(*) filter(where l.credit_clp=purchase.total_clp and e.entry_date=purchase.issued_on)=1)
         is distinct from amount
  then raise exception 'Revisa el asiento de la compra antes de compensar.'; end if;

  result:=jsonb_build_object('sale',sale.folio,'purchase',purchase.folio,'date',p_date,'amount',amount,
    'issue',purchase.issued_on,'assetPurchase',asset_purchase,'net',net,'vat',tax);
  fingerprint:=encode(sha256(convert_to(jsonb_build_array(actor,ar,ap,sale,purchase,clients,suppliers,asset,vat,
    batch,proof,vat_proof,result)::text,'UTF8')),'hex');
  if not p_confirm then return result||jsonb_build_object('key',fingerprint); end if;
  if fingerprint is distinct from p_key then raise exception 'Cambió el respaldo. Vuelve a previsualizar.'; end if;

  detail:=jsonb_build_object('receivable_id',ar.id,'payable_id',ap.id,'sale_id',sale.id,'purchase_id',purchase.id);
  if asset_purchase then
    pj:=public.accounting_create_journal_entry(jsonb_build_object(
      'entity_id',p_entity,'entry_date',purchase.issued_on,'description','Compra Facto '||purchase.folio||' / equipo de climatización',
      'reference',purchase.folio,'idempotency_key','facto-document:'||purchase.id,'status','validated',
      'lines',jsonb_build_array(jsonb_build_object('account_id',asset,'debit_clp',net),
        jsonb_build_object('account_id',vat,'debit_clp',tax),
        jsonb_build_object('account_id',suppliers,'credit_clp',amount))),actor);
    update public.accounting_journal_entries set source_document_id=purchase.id,source_type='FACTO'
      where id=pj and status='validated' returning entry_number into strict pnum;
    perform public.accounting_post_journal_entry(pj);
  end if;
  j:=public.accounting_create_journal_entry(jsonb_build_object(
    'entity_id',p_entity,'entry_date',p_date,
    'description','Compensación sin banco / venta '||sale.folio||' / compra '||purchase.folio,
    'reference','COMP-'||sale.folio||'-'||purchase.folio,'status','validated',
    'idempotency_key','invoice-offset:'||fingerprint,
    'lines',jsonb_build_array(jsonb_build_object('account_id',suppliers,'debit_clp',amount,'metadata',detail),
      jsonb_build_object('account_id',clients,'credit_clp',amount,'metadata',detail))),actor);
  perform public.accounting_post_journal_entry(j);
  select entry_number into strict num from public.accounting_journal_entries where id=j and status='posted';
  insert into public.accounting_invoice_offsets(entry_id,entity_id,receivable_id,payable_id,amount_clp,effective_on)
    values(j,p_entity,ar.id,ap.id,amount,p_date);
  insert into public.accounting_receivable_allocations(receivable_id,journal_entry_id,offset_entry_id,amount_clp,allocated_on,status,created_by)
    values(ar.id,j,j,amount,p_date,'confirmed',actor);
  insert into public.accounting_payable_allocations(payable_id,journal_entry_id,offset_entry_id,amount_clp,allocated_on,status,created_by)
    values(ap.id,j,j,amount,p_date,'confirmed',actor);
  update public.accounting_receivables set paid_amount_clp=paid_amount_clp+amount,status='paid',updated_at=now()
    where id=ar.id and entity_id=p_entity and balance_clp=amount;
  if not found then raise exception 'Saldo de cliente modificado'; end if;
  update public.accounting_payables set paid_amount_clp=paid_amount_clp+amount,status='paid',updated_at=now()
    where id=ap.id and entity_id=p_entity and balance_clp=amount;
  if not found then raise exception 'Saldo de proveedor modificado'; end if;
  insert into public.accounting_audit_events(entity_id,actor_id,action,entity_type,entity_id_text,new_value)
    values(p_entity,actor,'invoice.offset','journal_entry',j::text,
      result||detail||jsonb_build_object('proof',proof,'vatProof',vat_proof,'purchaseEntry',pj,'batch',batch));
  return result||jsonb_build_object('entry',num,'purchaseEntry',pnum);
end $fn$;
revoke all on function public.accounting_invoice_offset(uuid,uuid,uuid,date,text,text,boolean,text) from public,anon;
grant execute on function public.accounting_invoice_offset(uuid,uuid,uuid,date,text,text,boolean,text) to authenticated;
notify pgrst,'reload schema';
commit;
