begin;

-- Source documents already have a source_id column; use unambiguous local names.
create or replace function public.accounting_save_management_cost_reviews(p_entity_id uuid, p_rows jsonb, p_actor_id uuid, p_correlation_id uuid)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare item jsonb; doc public.accounting_source_documents; previous public.accounting_management_cost_reviews;
  payload jsonb; v_source_id uuid; v_related_id uuid; saved_id uuid; saved_ids jsonb := '[]'::jsonb; next_revision integer;
begin
  if not exists (select 1 from public.profiles where id=p_actor_id and active=true and role in ('administrador','finanzas'))
    then raise exception 'management_review_permission'; end if;
  if not exists (select 1 from public.accounting_entities where id=p_entity_id and active=true)
    or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 50
    then raise exception 'management_review_input'; end if;
  if (select count(distinct r->'payload'->>'sourceDocumentId') from jsonb_array_elements(p_rows) r) <> jsonb_array_length(p_rows)
    then raise exception 'management_review_duplicates'; end if;
  -- Lock sources in stable order, including related invoices, before revalidation.
  perform id from public.accounting_source_documents where id in (
    select (r->'payload'->>'sourceDocumentId')::uuid from jsonb_array_elements(p_rows) r
    union select (r->>'relatedId')::uuid from jsonb_array_elements(p_rows) r where r->>'relatedId' is not null
  ) order by id for update;
  for item in select value from jsonb_array_elements(p_rows) order by value->'payload'->>'sourceDocumentId' loop
    payload := item->'payload'; v_source_id := (payload->>'sourceDocumentId')::uuid; v_related_id := (item->>'relatedId')::uuid;
    select * into strict doc from public.accounting_source_documents where id=v_source_id and entity_id=p_entity_id;
    if public.accounting_management_source_snapshot(v_source_id) is distinct from item->'sourceSnapshot'
      or (v_related_id is not null and (not exists (select 1 from public.accounting_source_documents where id=v_related_id and entity_id=p_entity_id)
        or public.accounting_management_source_snapshot(v_related_id) is distinct from item->'relatedSnapshot'))
      then raise exception 'management_review_source_changed'; end if;
    if doc.source_type <> 'FACTO' or doc.currency <> 'CLP' or doc.exchange_rate <> 1
      or doc.status not in ('validated','posted') or doc.data_quality <> 'validated'
      or (item->'sourceSnapshot'->>'sii') = '5' or doc.issued_on > (now() at time zone 'America/Santiago')::date
      or char_length(payload->>'evidence') not between 30 and 2000
      or (payload->>'folio') is distinct from doc.folio or (payload->>'date')::date is distinct from doc.issued_on
      or (payload->>'netClp')::numeric is distinct from doc.net_amount + doc.exempt_amount
      then raise exception 'management_review_document'; end if;
    if ((payload->>'kind') = 'estimate' and (doc.document_type not in ('sales_invoice','sales_exempt_invoice','sales_receipt','sales_exempt_receipt') or v_related_id is not null))
      or ((payload->>'kind') <> 'estimate' and (doc.document_type <> 'sales_credit_note' or v_related_id is null))
      then raise exception 'management_review_kind'; end if;
    perform id from public.accounting_journal_entries where source_document_id=v_source_id order by id for update;
    if exists (select 1 from public.accounting_journal_lines l join public.accounting_journal_entries e on e.id=l.entry_id
      join public.accounting_accounts a on a.id=l.account_id where e.source_document_id=v_source_id and a.classification in ('cost_of_sales','inventory'))
      then raise exception 'management_review_cost_exists'; end if;
    select * into previous from public.accounting_management_cost_reviews where source_document_id=v_source_id order by revision desc limit 1;
    if found and previous.payload = payload and previous.source_snapshot=item->'sourceSnapshot'
      and previous.related_snapshot is not distinct from nullif(item->'relatedSnapshot','null'::jsonb) then
      saved_ids := saved_ids || jsonb_build_array(previous.id); continue;
    end if;
    if coalesce(previous.revision,0) <> (item->>'expectedRevision')::integer then raise exception 'management_review_concurrent'; end if;
    next_revision := coalesce(previous.revision,0)+1;
    insert into public.accounting_management_cost_reviews(entity_id,source_document_id,related_source_id,revision,kind,payload,source_snapshot,related_snapshot,actor_id)
      values(p_entity_id,v_source_id,v_related_id,next_revision,payload->>'kind',payload,item->'sourceSnapshot',nullif(item->'relatedSnapshot','null'::jsonb),p_actor_id) returning id into saved_id;
    insert into public.accounting_audit_events(entity_id,actor_id,action,entity_type,entity_id_text,reason,previous_value,new_value,correlation_id)
      values(p_entity_id,p_actor_id,'management_cost_review_saved','accounting_management_cost_reviews',saved_id::text,payload->>'evidence',
        case when previous.id is null then null else to_jsonb(previous) end,
        jsonb_build_object('payload',payload,'revision',next_revision,'sourceDocumentId',v_source_id,'journalEntriesCreated',0),p_correlation_id);
    saved_ids := saved_ids || jsonb_build_array(saved_id);
  end loop;
  return jsonb_build_object('saved',jsonb_array_length(saved_ids),'ids',saved_ids,'journalEntriesCreated',0,'inventoryMovementsCreated',0,'paymentsCreated',0);
end $$;

notify pgrst, 'reload schema';
commit;
