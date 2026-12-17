-- Review an existing receipt from the retired Facto holding account.
-- Do not edit bank identities or reapply the receipt to the customer's balance.
begin;
-- Same RPC, with an optional declaration for a manually verified surplus.
-- Replace the old signature atomically; eight-argument callers still require exact deposits.
drop function public.accounting_review_legacy_check(uuid,uuid,uuid,uuid,uuid,boolean,text,text);
create function public.accounting_review_legacy_check(
  p_entity uuid, p_actor uuid, p_batch uuid, p_check uuid, p_deposit uuid,
  p_replacement boolean, p_evidence text, p_key text, p_split jsonb default null
) returns jsonb language plpgsql security invoker set search_path = pg_catalog, public
as $legacy$
declare
  k accounting_checks%rowtype;
  tx accounting_bank_transactions%rowtype;
  bank accounting_bank_accounts%rowtype;
  old_bank accounting_bank_accounts%rowtype;
  receipt accounting_receivable_allocations%rowtype;
  ar accounting_receivables%rowtype;
  src accounting_source_documents%rowtype;
  original jsonb;
  alloc jsonb;
  rut text;
  cut date;
  current_batch uuid;
  clients uuid;
  suspense uuid;
  portfolio uuid;
  staged uuid;
  open_period uuid;
  recon uuid;
  journal uuid;
  entry_no bigint;
  detail jsonb;
  result jsonb;
  fingerprint text;
  proof text := btrim(p_evidence);
  residual numeric;
  today_cl date := (now() at time zone 'America/Santiago')::date;
begin
  if auth.role() is distinct from 'service_role' or not exists (
    select from profiles where id=p_actor and active and role='administrador'
  ) or not exists (select from accounting_entities where id=p_entity and active)
  then raise exception 'Acceso no autorizado'; end if;
  if p_replacement is null or proof is null or length(proof) not between 8 and 240
    then return jsonb_build_object('blocked','Indica el tipo de abono y su respaldo.'); end if;
  if p_key is not null then
    set local lock_timeout='2s';
    lock table accounting_import_batches, accounting_import_rows, accounting_checks,
      accounting_facto_sync_leases, accounting_receivables, accounting_receivable_allocations,
      accounting_reconciliations, accounting_reconciliation_links, accounting_bank_transactions,
      accounting_journal_entries, accounting_journal_lines, accounting_bank_accounts
      in share row exclusive mode nowait;
  end if;
  if exists(select from accounting_facto_sync_leases where entity_id=p_entity and expires_at>now())
    then return jsonb_build_object('blocked','Espera a que termine la sincronización.'); end if;

  select id,(created_at at time zone 'America/Santiago')::date into current_batch,cut
    from accounting_import_batches where entity_id=p_entity and source_type='CHECKS'
    and import_profile='facto_checks_banco_estado' and status in ('imported','partial')
    order by created_at desc,id desc limit 1;
  select * into k from accounting_checks where entity_id=p_entity and id=p_check
    and status='deposited' and source_status='Inactivo' and bank_evidence_status='pending'
    and source_business_key is not null and import_batch_id<>current_batch and deposited_on is null
    and amount_clp>0 and amount_clp=trunc(amount_clp) and jsonb_array_length(metadata->'allocations')=1
    and facto_collected_on between received_on and least(cut,today_cl);
  if not found or p_batch is distinct from current_batch or cut>today_cl
    or (select count(*) from accounting_import_batches b
        where b.id in (p_batch,k.import_batch_id) and b.entity_id=p_entity and b.source_type='CHECKS'
        and b.import_profile='facto_checks_banco_estado' and b.error_count=0
        and (b.status='imported' or (b.id=k.import_batch_id and b.status='partial'))
        and b.row_count>0 and b.row_count=(select count(*) from accounting_import_rows i where i.batch_id=b.id)
        and not exists(select from accounting_import_rows i where i.batch_id=b.id and
          (i.status not in ('imported','duplicate') or cardinality(i.validation_errors)>0)))<>2
    then return jsonb_build_object('blocked','Cheque protegido, corte distinto o informe incompleto.'); end if;

  select * into old_bank from accounting_bank_accounts where id=k.settlement_bank_account_id
    and entity_id=p_entity and not active and institution='BancoEstado' and currency='CLP'
    and account_number_masked='Pendiente cartola Facto';
  if not found or exists(select from accounting_bank_transactions where bank_account_id=old_bank.id)
    or exists(select from accounting_reconciliation_links where target_type='check' and target_id=k.id)
    or exists(select from accounting_checks x where x.entity_id=p_entity and x.id<>k.id
      and (x.source_business_key=k.source_business_key or (ltrim(x.check_number,'0')=ltrim(k.check_number,'0')
        and x.received_on=k.received_on and (x.amount_clp=k.amount_clp or lower(x.bank_name)=lower(k.bank_name)))))
    or exists(select from accounting_import_rows i join accounting_import_batches b on b.id=i.batch_id
      where b.entity_id=p_entity and b.source_type='CHECKS' and b.status in ('partial','imported')
        and i.id<>k.source_row_id and ltrim(i.normalized_data->>'check_number','0')=ltrim(k.check_number,'0')
        and i.normalized_data->>'received_on'=k.received_on::text)
    then return jsonb_build_object('blocked','Ficha no histórica o instrumento repetido o conciliado.'); end if;

  alloc:=k.metadata->'allocations'->0;
  select normalized_data into original from accounting_import_rows
    where id=k.source_row_id and batch_id=k.import_batch_id and status='imported';
  select * into ar from accounting_receivables where entity_id=p_entity and id=k.receivable_id;
  select * into src from accounting_source_documents where entity_id=p_entity and id=ar.source_document_id
    and source_type='FACTO' and document_type='sales_invoice' and status in ('posted','validated')
    and data_quality='validated' and currency='CLP' and total_clp=total_amount and total_clp>=k.amount_clp for share;
  rut:=regexp_replace(upper(src.counterpart_tax_id),'[^0-9K]','','g');
  if (original->>'kind'='check' and original->>'check_number'=k.check_number
      and original->>'source_status'=k.source_status and original->>'issuer_bank'=k.bank_name
      and original->>'settlement_institution'=old_bank.institution and original->>'received_on'=k.received_on::text
      and original->>'due_on'=k.facto_collected_on::text and original->>'source_document_number'=src.folio
      and alloc->>'source_row_id'=k.source_row_id::text and alloc->>'receivable_id'=ar.id::text
      and (alloc->>'source_document_id' is null or alloc->>'source_document_id'=src.id::text)
      and alloc->>'source_document_number'=src.folio and (original->>'amount_clp')::numeric=k.amount_clp
      and (alloc->>'amount_clp')::numeric=k.amount_clp and length(rut)>=7
      and regexp_replace(upper(original->>'customer_tax_id'),'[^0-9K]','','g')=rut
      and regexp_replace(upper(alloc->>'customer_tax_id'),'[^0-9K]','','g')=rut
      and regexp_replace(upper(ar.customer_tax_id),'[^0-9K]','','g')=rut
      and ar.document_number=src.folio and ar.issued_on=src.issued_on and ar.currency='CLP'
      and ar.status in ('pending','overdue','partial','paid') and ar.original_amount_clp=src.total_clp) is not true
    then return jsonb_build_object('blocked','El cheque, la factura y el auxiliar no coinciden.'); end if;

  select id into strict clients from accounting_accounts where entity_id=p_entity and classification='receivables' and active and allows_posting;
  select id into strict portfolio from accounting_accounts where entity_id=p_entity and classification='checks_portfolio' and active and allows_posting;
  select id into strict suspense from accounting_accounts where entity_id=p_entity and classification='suspense_liability' and active and allows_posting;
  select * into receipt from accounting_receivable_allocations where check_id=k.id and receivable_id=ar.id
    and status='confirmed' and amount_clp=k.amount_clp and bank_transaction_id is null
    and allocated_on between src.issued_on and k.facto_collected_on;
  if not found or (select count(*) from accounting_receivable_allocations where check_id=k.id)<>1
    or not exists(select from accounting_journal_entries j where j.entity_id=p_entity and j.id=receipt.journal_entry_id
      and j.status='posted' and j.currency='CLP' and j.source_document_id=src.id and j.entry_date=receipt.allocated_on
      and j.idempotency_key='facto-check-receivable:'||k.id::text||':'||ar.id::text
      and (select count(*)=2 and count(*) filter(where account_id=portfolio and debit_clp=k.amount_clp)=1
        and count(*) filter(where account_id=clients and credit_clp=k.amount_clp)=1
        from accounting_journal_lines where entry_id=j.id))
    or not exists(select 1 from accounting_journal_entries j join accounting_journal_lines l on j.id=l.entry_id
      where j.entity_id=p_entity and j.source_document_id=src.id and l.account_id=clients and j.status in ('posted','reversed')
      having bool_and(j.status='posted' and j.currency='CLP') and sum(l.debit_clp-l.credit_clp)=ar.balance_clp
        and count(*) filter(where l.debit_clp=src.total_clp and j.entry_date=src.issued_on)=1)
    then return jsonb_build_object('blocked','No se verificaron la venta, la recepción y su saldo en el mayor.'); end if;

  -- A replacement requires a confirmed transfer from the invoice holder.
  -- No implicit tolerance. Positive remainders stay in suspense on a partial transaction.
  select * into tx from accounting_bank_transactions t where t.id=p_deposit and t.entity_id=p_entity
    and t.transaction_date between greatest(k.received_on,receipt.allocated_on) and k.facto_collected_on
    and t.reconciliation_status='unmatched' and t.currency='CLP' and t.credit=t.amount_clp and t.debit=0
    and t.metadata->>'classification_locked' is distinct from 'true';
  select * into bank from accounting_bank_accounts b where b.entity_id=p_entity and b.id=tx.bank_account_id
    and b.active and b.currency='CLP' and b.institution=case when p_replacement then 'Scotiabank' else old_bank.institution end
    and (p_replacement or b.ledger_account_id=old_bank.ledger_account_id);
  residual:=tx.credit-k.amount_clp;
  if not found or (case when p_replacement then p_split is null and residual in (0,1) and upper(tx.description) like 'TEF %'
        and regexp_replace(split_part(upper(tx.description),' ',2),'[^0-9K]','','g')=rut
      else upper(tx.description) ~ 'DEP[OÓ]SITO.*(DOCUMENT|CHEQUE)' and
        ((p_split is null and residual=0) or
         (residual between 1 and 301 and residual=trunc(residual)
          and p_split=jsonb_build_object('operation',tx.operation_number,'remainder',residual)))
      end) is not true
    or exists(select from accounting_reconciliations where bank_transaction_id=tx.id)
    or exists(select from accounting_receivable_allocations where bank_transaction_id=tx.id)
    or not exists(select from accounting_import_rows i join accounting_import_batches b on b.id=i.batch_id
      where i.id=tx.source_row_id and b.id=tx.import_batch_id and b.entity_id=p_entity and b.status='imported'
        and b.source_type=case when p_replacement then 'SCOTIABANK' else 'BANCO_ESTADO' end and i.status='imported'
        and i.normalized_data->>'transaction_date'=tx.transaction_date::text and i.normalized_data->>'currency'='CLP'
        and i.normalized_data->>'operation_number'=tx.operation_number and length(btrim(tx.operation_number))>0
        and i.normalized_data->>'description'=tx.description and (i.normalized_data->>'credit')::numeric=tx.credit
        and (i.normalized_data->>'debit')::numeric=0)
    then return jsonb_build_object('blocked','El abono no coincide con el respaldo original o ya está en uso.'); end if;
  -- Prefer the closer compatible deposit. A pending cheque of equal or higher
  -- value must be resolved first if it competes for the same partial deposit.
  if p_split is not null and (
    exists(select from accounting_checks x where x.entity_id=p_entity and x.id<>k.id
      and x.amount_clp between k.amount_clp and tx.credit and x.bank_evidence_status='pending'
      and tx.transaction_date between x.received_on and coalesce(x.facto_collected_on,today_cl))
    or exists(select from accounting_bank_transactions t where t.entity_id=p_entity
      and t.bank_account_id=bank.id and t.id<>tx.id and t.reconciliation_status<>'ignored'
      and t.currency='CLP' and t.transaction_date between greatest(k.received_on,receipt.allocated_on) and k.facto_collected_on
      and (t.operation_number=tx.operation_number or (t.credit between k.amount_clp and tx.credit
        and t.reconciliation_status='unmatched' and upper(t.description) ~ 'DEP[OÓ]SITO.*(DOCUMENT|CHEQUE)'))))
    then return jsonb_build_object('blocked','Hay otro cheque o depósito compatible. Revisa primero la otra operación.'); end if;
  if exists(select from accounting_checks x where x.entity_id=p_entity and x.id<>k.id
      and (x.metadata->>'matched_bank_transaction_id'=tx.id::text or
        (x.amount_clp between tx.credit-case when p_replacement then 1 else 0 end and tx.credit
         and tx.transaction_date between x.received_on and coalesce(x.facto_collected_on,today_cl))))
    or exists(select from accounting_bank_transactions t join accounting_bank_accounts b on b.id=t.bank_account_id
      where t.entity_id=p_entity and t.id<>tx.id and t.currency='CLP' and t.reconciliation_status<>'ignored'
        and t.transaction_date between k.received_on and k.facto_collected_on
        and ((b.institution=old_bank.institution and t.credit=k.amount_clp
              and upper(t.description) ~ 'DEP[OÓ]SITO.*(DOCUMENT|CHEQUE)')
          or (b.institution='Scotiabank' and t.credit in (k.amount_clp,k.amount_clp+1)
              and upper(t.description) like 'TEF %'
              and regexp_replace(split_part(upper(t.description),' ',2),'[^0-9K]','','g')=rut)))
    then return jsonb_build_object('blocked','Más de un cheque o abono compatible. Revisa los comprobantes.'); end if;

  select j.id into staged from accounting_journal_entries j where j.entity_id=p_entity
    and j.idempotency_key='bank-transaction:'||tx.id::text and j.status='posted'
    and j.currency='CLP' and j.entry_date=tx.transaction_date
    and (select count(*)=2 and count(*) filter(where account_id=bank.ledger_account_id and debit_clp=tx.credit)=1
         and count(*) filter(where account_id=suspense and credit_clp=tx.credit)=1
         from accounting_journal_lines where entry_id=j.id);
  select id into open_period from accounting_periods where entity_id=p_entity and status='open'
    and tx.transaction_date between starts_on and ends_on for share;
  if staged is null or open_period is null then
    return jsonb_build_object('blocked','Falta el asiento bancario o el período no está abierto.'); end if;

  result:=jsonb_build_object('kind','deposit','replacement',p_replacement,'folio',src.folio,'number',k.check_number,
    'amount',k.amount_clp,'residual',residual,'date',tx.transaction_date,'before',ar.balance_clp,'after',ar.balance_clp,
    'debit',(select code from accounting_accounts where id=suspense),'credit',(select code from accounting_accounts where id=portfolio),
    'createAuxiliary',false,'applied',false);
  fingerprint:=encode(sha256(convert_to(jsonb_build_array(p_actor,p_entity,p_batch,open_period,
    suspense,portfolio,k,original,ar,src.id,src.updated_at,receipt,old_bank.id,bank.id,tx,staged,proof,result)::text,'UTF8')),'hex');
  if p_key is null then return result||jsonb_build_object('reviewKey',fingerprint); end if;
  if p_key<>fingerprint then return jsonb_build_object('blocked','El respaldo cambió. Vuelve a revisar el cheque.'); end if;

  insert into accounting_reconciliations(entity_id,bank_transaction_id,status,confidence,matched_amount_clp,
    explanation,confirmed_by,confirmed_at)
    values(p_entity,tx.id,'confirmed','manual',k.amount_clp,proof,p_actor,now()) returning id into recon;
  insert into accounting_reconciliation_links(reconciliation_id,target_type,target_id,target_reference,allocated_amount_clp)
    values(recon,'check',p_check,k.check_number,k.amount_clp);
  detail:=jsonb_build_object('check_id',p_check,'source_document_id',src.id,'batch_id',k.import_batch_id,
    'current_batch',p_batch,'bank_transaction_id',tx.id,'staged',staged,'receipt',receipt.journal_entry_id,
    'replacement',p_replacement,'residual',residual,'bank_account',bank.id,'original_bank',old_bank.id,
    'partial_deposit',p_split,'gross_credit',tx.credit);
  journal:=public.accounting_create_journal_entry(jsonb_build_object(
    'entity_id',p_entity,'entry_date',tx.transaction_date,'reference',recon::text,
    'currency','CLP','status','validated','idempotency_key','bank-reconciliation:'||recon::text,
    'description',case when p_replacement then 'Transferencia en reemplazo del cheque ' else 'Depósito del cheque ' end
      ||k.check_number||' / Factura '||src.folio,
    'lines',jsonb_build_array(jsonb_build_object('account_id',suspense,'debit_clp',k.amount_clp,'metadata',detail),
      jsonb_build_object('account_id',portfolio,'credit_clp',k.amount_clp,'metadata',detail))),p_actor);
  update accounting_journal_entries set source_type='SYSTEM'
    where id=journal and entity_id=p_entity and status='validated' and created_by=p_actor and period_id=open_period
    returning entry_number into strict entry_no;
  perform public.accounting_post_journal_entry(journal);
  if not exists(select from accounting_journal_entries where id=journal and status='posted')
    then raise exception 'No se comprobó el asiento'; end if;
  update accounting_bank_transactions set reconciliation_status=case when residual>0 then 'partial' else 'matched' end,
    updated_at=now() where id=tx.id and reconciliation_status='unmatched';
  if not found then raise exception 'El abono cambió'; end if;
  update accounting_checks set status=case when p_replacement then 'replaced' else 'collected' end,
    bank_evidence_status=case when p_replacement then 'not_required' else 'matched' end,
    deposited_on=case when not p_replacement then tx.transaction_date end,
    metadata=metadata||jsonb_build_object('legacy_reconciliation',recon,'transfer_replacement',p_replacement,
      'matched_bank_transaction_id',tx.id,'matched_bank_transaction_date',tx.transaction_date), updated_at=now()
    where id=p_check and bank_evidence_status='pending' and status='deposited';
  if not found then raise exception 'El cheque cambió'; end if;
  insert into accounting_audit_events(entity_id,actor_id,action,entity_type,entity_id_text,new_value)
    values(p_entity,p_actor,'check.reviewed_legacy','check',p_check::text,detail||jsonb_build_object(
      'receivable_id',ar.id,'reconciliation_id',recon,'journal_entry_id',journal,
      'evidence',proof,'review',fingerprint,'amount',k.amount_clp,'date',tx.transaction_date));
  return result||jsonb_build_object('applied',true,'entryNumber',entry_no);
end;
$legacy$;
revoke all on function public.accounting_review_legacy_check(uuid,uuid,uuid,uuid,uuid,boolean,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.accounting_review_legacy_check(uuid,uuid,uuid,uuid,uuid,boolean,text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
