begin;

alter table public.accounting_source_documents
  add column if not exists foreign_trade_operation_id uuid references public.import_shipments(id) on delete restrict,
  add column if not exists documentary_review jsonb;

create or replace function public.accounting_invalidate_foreign_review()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if ((tg_op='INSERT' and (new.foreign_trade_operation_id is not null or new.documentary_review is not null))
    or (tg_op='UPDATE' and (new.foreign_trade_operation_id is distinct from old.foreign_trade_operation_id
      or new.documentary_review is distinct from old.documentary_review)))
    and current_user not in ('service_role','postgres') then
    raise exception 'foreign_review_backend_required';
  end if;
  if old.documentary_review->>'status' = 'confirmed' and (
    row(new.raw_payload,new.source_type,new.document_type,new.external_id,new.folio,new.issued_on,new.counterpart_tax_id,new.counterpart_name,new.currency,
      new.exchange_rate,new.net_amount,new.exempt_amount,new.tax_amount,new.total_amount,new.total_clp)
    is distinct from
    row(old.raw_payload,old.source_type,old.document_type,old.external_id,old.folio,old.issued_on,old.counterpart_tax_id,old.counterpart_name,old.currency,
      old.exchange_rate,old.net_amount,old.exempt_amount,old.tax_amount,old.total_amount,old.total_clp)
  ) then
    if old.status = 'posted' then raise exception 'foreign_review_posted_source_changed'; end if;
    new.status := 'pending';
    new.data_quality := 'pending';
    new.documentary_review := old.documentary_review || jsonb_build_object(
      'status','stale','invalidated_at',now(),'reason','Facto source changed after review');
  end if;
  return new;
end $$;

drop trigger if exists accounting_invalidate_foreign_review on public.accounting_source_documents;
create trigger accounting_invalidate_foreign_review before insert or update on public.accounting_source_documents
for each row execute function public.accounting_invalidate_foreign_review();

create or replace function public.accounting_confirm_foreign_documentary_review(
  p_entity_id uuid, p_operation_id uuid, p_operation_updated_at timestamptz,
  p_expected jsonb, p_reason text, p_actor_id uuid, p_correlation_id uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_operation public.import_shipments%rowtype;
  v_source public.accounting_source_documents%rowtype;
  v_expected jsonb;
  v_header jsonb;
  v_review jsonb;
  v_count integer := 0;
  v_total numeric := 0;
begin
  if not exists (select 1 from public.profiles where id=p_actor_id and role='administrador' and active) then
    raise exception 'foreign_review_admin_required';
  end if;
  if jsonb_typeof(p_expected) is distinct from 'array' or jsonb_array_length(p_expected) not between 1 and 20
    or length(trim(coalesce(p_reason,''))) not between 20 and 1200 then
    raise exception 'foreign_review_invalid_request';
  end if;
  if (select count(distinct value->>'id') from jsonb_array_elements(p_expected)) <> jsonb_array_length(p_expected) then
    raise exception 'foreign_review_duplicate_selection';
  end if;
  select * into v_operation from public.import_shipments where id=p_operation_id for share;
  if not found or v_operation.status='cancelled' or v_operation.updated_at is distinct from p_operation_updated_at then
    raise exception 'foreign_review_operation_changed';
  end if;
  -- Lock the complete selection before validating or writing any member of the batch.
  perform id from public.accounting_source_documents where entity_id=p_entity_id
    and id in (select (value->>'id')::uuid from jsonb_array_elements(p_expected)) order by id for update;
  for v_expected in select value from jsonb_array_elements(p_expected) order by value->>'id' loop
    select * into v_source from public.accounting_source_documents
      where entity_id=p_entity_id and id=(v_expected->>'id')::uuid;
    if not found or v_source.updated_at is distinct from (v_expected->>'updatedAt')::timestamptz then
      raise exception 'foreign_review_source_changed';
    end if;
    v_header := v_source.raw_payload || coalesce(v_source.raw_payload->'header','{}'::jsonb);
    if v_source.source_type <> 'FACTO' or v_source.document_type <> 'purchase_document'
      or v_source.status <> 'pending' or v_source.data_quality <> 'pending'
      or v_header->>'document_type_id' is distinct from '57'
      or v_header->>'received_issued_flag' is distinct from '0'
      or v_header->>'document_status' is distinct from '1'
      or v_header->>'document_id' is distinct from v_source.external_id
      or v_header->>'taxbureau_validation_status'='5'
      or v_source.foreign_trade_operation_id is not null and v_source.foreign_trade_operation_id<>p_operation_id
      or v_source.issued_on is null or v_source.issued_on > (now() at time zone 'America/Santiago')::date
      or v_source.exchange_rate<=0 or v_source.net_amount<0 or v_source.exempt_amount<0
      or v_source.tax_amount<0 or v_source.total_amount<=0
      or abs(v_source.net_amount+v_source.exempt_amount+v_source.tax_amount-v_source.total_amount)>1
      or abs(v_source.total_amount*v_source.exchange_rate-v_source.total_clp)>1 then
      raise exception 'foreign_review_source_not_eligible';
    end if;
    if exists (select 1 from public.accounting_journal_entries where source_document_id=v_source.id
      and status in ('posted','reversed')) then
      raise exception 'foreign_review_existing_crm_posting';
    end if;
    if exists (select 1 from public.accounting_source_documents other
      where other.entity_id=p_entity_id and other.id<>v_source.id and other.source_type='FACTO'
        and other.document_type='purchase_document' and other.status not in ('voided','duplicate')
        and (other.external_id=v_source.external_id or (other.folio=v_source.folio
          and other.issued_on=v_source.issued_on and other.counterpart_tax_id=v_source.counterpart_tax_id))) then
      raise exception 'foreign_review_duplicate_source';
    end if;
    v_review := jsonb_build_object('status','confirmed','reviewed_by',p_actor_id,'reviewed_at',now(),
      'facto_accounting','confirmed_by_user','reason',trim(p_reason),
      'operation_reference',v_operation.reference,'proforma',v_operation.supplier_proforma_number,
      'crm_posting_created',false,'correlation_id',p_correlation_id);
    update public.accounting_source_documents set status='validated',data_quality='validated',
      foreign_trade_operation_id=p_operation_id,documentary_review=v_review,updated_at=now()
      where id=v_source.id;
    insert into public.accounting_audit_events(entity_id,actor_id,action,entity_type,entity_id_text,reason,
      previous_value,new_value,correlation_id)
    values(p_entity_id,p_actor_id,'facto.foreign_documentary_review_confirmed','source_document',v_source.id::text,trim(p_reason),
      jsonb_build_object('status',v_source.status,'data_quality',v_source.data_quality,
        'operation_id',v_source.foreign_trade_operation_id,'documentary_review',v_source.documentary_review),
      jsonb_build_object('status','validated','data_quality','validated','operation_id',p_operation_id,
        'documentary_review',v_review,'folio',v_source.folio,'net_clp',(v_source.net_amount+v_source.exempt_amount)*v_source.exchange_rate),
      p_correlation_id);
    v_count := v_count+1;
    v_total := v_total+(v_source.net_amount+v_source.exempt_amount)*v_source.exchange_rate;
  end loop;
  return jsonb_build_object('reviewed',v_count,'netClp',v_total,'operationId',p_operation_id,
    'journalEntriesCreated',0,'payablesCreated',0,'inventoryMovementsCreated',0);
end $$;

revoke all on function public.accounting_confirm_foreign_documentary_review(uuid,uuid,timestamptz,jsonb,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.accounting_confirm_foreign_documentary_review(uuid,uuid,timestamptz,jsonb,text,uuid,uuid) to service_role;
revoke all on function public.accounting_invalidate_foreign_review() from public,anon,authenticated;

comment on column public.accounting_source_documents.documentary_review is
  'Human documentary confirmation and reported Facto accounting; never a CRM journal entry or inventory receipt.';
notify pgrst, 'reload schema';
commit;
