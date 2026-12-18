-- Registro documental. Ni cargar un F29 ni vincular una cartola genera un asiento.
begin;
create table if not exists public.accounting_vat_months (
 entity_id uuid not null references public.accounting_entities(id),
 period date not null check(extract(day from period)=1),
 form jsonb not null,
 version integer not null default 1,
 dins jsonb not null default '[]',
 bank_id uuid unique references public.accounting_bank_transactions(id),
 proof jsonb,
 entry_id uuid unique references public.accounting_journal_entries(id),
 updated_by uuid not null references auth.users(id),
 updated_at timestamptz not null default now(),
 primary key(entity_id,period)
);
create unique index if not exists accounting_vat_folio on public.accounting_vat_months(entity_id,(form->>'folio'));
alter table public.accounting_vat_months enable row level security;
revoke all on public.accounting_vat_months from public, anon, authenticated;

create or replace function public.accounting_vat_review(p_entity uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.accounting_has_permission('accounting.ledger.view')
   or not exists(select 1 from public.accounting_entities where id=p_entity and active and functional_currency='CLP')
   then raise exception 'Acceso no autorizado al registro tributario.'; end if;
 if p_from is null or p_to is null or p_from>p_to or p_to>p_from+interval '10 years'
   then raise exception 'Rango de consulta inválido.'; end if;
 return (
  with months as (
   select d::date as m from generate_series(date_trunc('month',p_from::timestamp),p_to::timestamp,interval '1 month') d
  ), utm(m,pesos) as (
   -- Mes de vencimiento, no de presentación. Sin los dos valores no se propone ajuste.
   -- https://www.sii.cl/valores_y_fechas/utm/utm2026.htm
   values (date '2026-01-01',69751), (date '2026-02-01',69611), (date '2026-03-01',69889),
          (date '2026-04-01',69889), (date '2026-05-01',70588), (date '2026-06-01',71506),
          (date '2026-07-01',71649), (date '2026-08-01',71649), (date '2026-09-01',71721),
          (date '2026-10-01',72151), (date '2026-11-01',72440), (date '2026-12-01',72802)
  ), ledger as (
   select date_trunc('month',e.entry_date::timestamp)::date as m,
    sum(case when a.classification='vat_debit' then l.credit_clp-l.debit_clp else 0 end) as debit,
    sum(case when a.classification='vat_credit' then l.debit_clp-l.credit_clp else 0 end) as credit,
    sum(case when e.id=closed.entry_id and a.classification='vat_debit' then l.debit_clp-l.credit_clp else 0 end) as cleared_d,
    sum(case when e.id=closed.entry_id and a.classification='vat_credit' then l.credit_clp-l.debit_clp else 0 end) as cleared_c
   from public.accounting_journal_entries e
   join public.accounting_journal_lines l on l.entry_id=e.id
   join public.accounting_accounts a on a.id=l.account_id and a.entity_id=e.entity_id
   left join public.accounting_vat_months closed on closed.entry_id=e.id and e.status='posted'
   where e.entity_id=p_entity and e.status in ('posted','reversed') and e.entry_date<=p_to
    and a.classification in ('vat_credit','vat_debit') group by 1
  ), carry as (
   select u.m, u.pesos as base, n.pesos as dest, prev.form->>'folio' as folio,
     (prev.form->>'remaining')::numeric as original, pj.status='posted' as posted,
     round(round((prev.form->>'remaining')::numeric/u.pesos,2)*n.pesos) as adjusted
   from utm u join utm n on n.m=u.m+interval '1 month'
   join public.accounting_vat_months prev on prev.entity_id=p_entity and prev.period=u.m-interval '1 month'
   left join public.accounting_journal_entries pj on pj.entity_id=p_entity and pj.id=prev.entry_id
   where (prev.form->>'remaining')::numeric>0
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'month',to_char(ms.m,'YYYY-MM'),'version',coalesce(v.version,0),'form',v.form,'dins',coalesce(v.dins,'[]'),
    'bankId',v.bank_id,'bankDate',b.transaction_date,'bankValid',coalesce(b.currency='CLP' and b.debit=(v.form->>'payable')::numeric
      and b.amount_clp=-b.debit and b.reconciliation_status<>'ignored' and b.transaction_date>=(v.form->>'filed')::date,false),
    'proof',v.proof,'entry',v.entry_id,'status',j.status,
    'carryReview',case when v.entry_id is not null then (
      select ev.new_value->'carryReview' from public.accounting_audit_events ev
       where ev.entity_id=v.entity_id and ev.entity_type='vat_month' and ev.entity_id_text=v.period::text
        and ev.action='vat.draft' and ev.new_value->>'entry_id'=v.entry_id::text limit 1
    ) when r.adjusted=(v.form->>'carry')::numeric and r.adjusted>0 and r.adjusted<>r.original then
      jsonb_build_object('folio',r.folio,'previous',r.original,'fromUtm',r.base,'toUtm',r.dest,
       'amount',r.adjusted-r.original,'posted',coalesce(r.posted,false),'accountCode',(
        select min(ac.code) from public.accounting_accounts ac
         where ac.entity_id=p_entity and ac.active and ac.allows_posting and coalesce(ac.currency,'CLP')='CLP'
           and ((r.adjusted>r.original and ac.classification='vat_indexation_gain' and ac.account_type='income' and ac.normal_balance='credit')
             or (r.adjusted<r.original and ac.classification='vat_indexation_loss' and ac.account_type='expense' and ac.normal_balance='debit'))
         having count(*)=1
       ))
    end,
    'dinReview',case when v.entry_id is not null then (
      select ev.new_value->'dinReview' from public.accounting_audit_events ev
      where ev.entity_id=v.entity_id and ev.entity_type='vat_month' and ev.entity_id_text=v.period::text
        and ev.action='vat.draft' and ev.new_value->>'entry_id'=v.entry_id::text
        and ev.new_value ? 'dinReview' limit 1
    ) end,
    'priorDebit',coalesce((select sum(x.debit) from ledger x where x.m<ms.m),0),
    'priorCredit',coalesce((select sum(x.credit) from ledger x where x.m<ms.m),0),
    'bookDebit',coalesce(l.debit+l.cleared_d,0),'bookCredit',coalesce(l.credit+l.cleared_c,0),
    'isOpen',exists(select 1 from public.accounting_periods where entity_id=p_entity and status='open'
      and ms.m>=starts_on and (ms.m+interval '1 month - 1 day')::date<=ends_on)
   ) order by ms.m),'[]'::jsonb)
  from months ms left join ledger l on l.m=ms.m
  left join carry r on r.m=ms.m
  left join public.accounting_vat_months v on v.entity_id=p_entity and v.period=ms.m
  left join public.accounting_journal_entries j on j.id=v.entry_id and j.entity_id=p_entity
  left join public.accounting_bank_transactions b on b.id=v.bank_id and b.entity_id=p_entity
 );
end $$;

-- Solo se reciben antecedentes. Las líneas del asiento se calculan en el servidor.
create or replace function public.accounting_vat_update(p_entity uuid,p_action text,p_items jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid(); today date:=(now() at time zone 'America/Santiago')::date;
 item jsonb; f jsonb; d jsonb; t jsonb; m date; cutoff date; rut text; k text;
 prev public.accounting_vat_months%rowtype; tx uuid; documents jsonb; evidence jsonb;
 num integer:=0; debit numeric; credits numeric; iva numeric; amount numeric;
 a uuid; c uuid; payable uuid; draft uuid; lines jsonb;
 review jsonb; review_note text;
 carry_review jsonb; delta numeric:=0; adjustment uuid;
begin
 if actor is null or not public.accounting_has_permission('accounting.ledger.view')
    or p_action is null or p_action not in ('import','evidence','draft')
    or not public.accounting_has_permission(case p_action when 'import' then 'accounting.import' when 'evidence' then 'accounting.reconcile' else 'accounting.entry.create' end)
    then raise exception 'No tienes permiso para esta operación tributaria.'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 60
    or (p_action<>'import' and jsonb_array_length(p_items)<>1) then raise exception 'Selección inválida.'; end if;
 select upper(regexp_replace(tax_id,'[^0-9kK]','','g')) into rut from public.accounting_entities
   where id=p_entity and active and functional_currency='CLP' for update;
 if rut is null then raise exception 'Empresa no disponible.'; end if;
 for item in select value from jsonb_array_elements(p_items) loop
  review:=null; review_note:=null;
  if item ? 'carryReview' and p_action<>'draft' then
   raise exception 'El reajuste de remanente solo corresponde a un borrador de cierre.';
  end if;
  if item ? 'dinReview' and p_action<>'draft' then
   raise exception 'La revisión DIN solo corresponde a un borrador de cierre.';
  end if;
  if coalesce(item->>'month','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'Período no válido.'; end if;
  m:=((item->>'month')||'-01')::date;
  cutoff:=(m+interval '1 month - 1 day')::date;
  if cutoff>=today then raise exception 'El mes aún no termina.'; end if;
  select * into prev from public.accounting_vat_months where entity_id=p_entity and period=m for update;
  if p_action='import' then
   f:=item;
   if f->>'rut' is distinct from rut or coalesce(f->>'folio','') !~ '^[0-9]{5,16}$'
    or coalesce(f->>'hash','') !~ '^[a-f0-9]{64}$' or coalesce(f->>'page','') !~ '^[1-9][0-9]{0,2}$'
    or coalesce(f->>'filed','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (f->>'filed')::date not between cutoff+1 and today
    or lower(coalesce(f->>'kind','')) not in ('primitiva','rectificatoria')
    or (f-array['month','rut','folio','filed','kind','debit','credits','carry','imports','remaining','vat','ppm','withheld','total','payable','hash','page'])<>'{}'::jsonb
    then raise exception 'Identidad o presentación del F29 inválida.'; end if;
   foreach k in array array['debit','credits','carry','imports','remaining','vat','ppm','withheld','total','payable'] loop
    if jsonb_typeof(f->k) is distinct from 'number' or (f->>k) !~ '^[0-9]{1,14}$' then raise exception 'Importe inválido en F29.'; end if;
   end loop;
   debit:=(f->>'debit')::numeric; credits:=(f->>'credits')::numeric; iva:=(f->>'vat')::numeric;
   if iva<>greatest(0,debit-credits) or (f->>'remaining')::numeric<>greatest(0,credits-debit)
     or (f->>'carry')::numeric+(f->>'imports')::numeric>credits or (f->>'total')::numeric<iva+(f->>'ppm')::numeric+(f->>'withheld')::numeric
     or (f->>'payable')::numeric<(f->>'total')::numeric then raise exception 'Los importes del F29 no cuadran.'; end if;
   if prev.version is not null then
    if (prev.form-'hash'-'page')=(f-'hash'-'page') then continue; end if;
    raise exception 'Existe otro F29 para este período. Revisar la rectificatoria sin sobrescribir.'; end if;
   insert into public.accounting_vat_months(entity_id,period,form,updated_by) values(p_entity,m,f,actor);
  else
   if prev.version is null or (item->>'version')::int is distinct from prev.version then raise exception 'El registro cambió. Actualiza la vista.'; end if;
   f:=prev.form;
   if p_action='evidence' then
    tx:=(item->>'bankId')::uuid;
    documents:=item->'dins'; evidence:=nullif(item->'proof','null'::jsonb);
    if jsonb_typeof(documents) is distinct from 'array' or jsonb_array_length(documents)>80
      or not (item ?& array['proof','bankId','dins']) then raise exception 'Respaldo incompleto.'; end if;
    if prev.entry_id is not null and documents<>prev.dins then raise exception 'Existe un asiento vinculado a estas DIN.'; end if;
    if tx is not null then
     perform 1 from public.accounting_bank_transactions b where b.id=tx and b.entity_id=p_entity and b.currency='CLP'
      and b.debit=(f->>'payable')::numeric and b.debit>0 and b.amount_clp=-b.debit
      and b.transaction_date between (f->>'filed')::date and today and b.reconciliation_status<>'ignored' for update;
     if not found then raise exception 'Cargo no verificable para este F29.'; end if;
    end if;
    for d in select value from jsonb_array_elements(documents) loop
     if coalesce(d->>'number','') !~ '^[0-9]{6,15}-[0-9K]$' or coalesce(d->>'paid','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or (d->>'paid')::date not between m and cutoff or coalesce(length(trim(d->>'proof')),0) not between 3 and 180
       or jsonb_typeof(d->'amount') is distinct from 'number' or (d->>'amount') !~ '^[0-9]{1,14}([.][0-9]{1,4})?$' or (d->>'amount')::numeric<=0
       or (d-array['number','paid','amount','proof'])<>'{}'::jsonb then raise exception 'Revisa número, fecha de pago, IVA y comprobante de la DIN.'; end if;
     if (select count(*) from jsonb_array_elements(documents) z where z->>'number'=d->>'number')<>1
       or exists(select 1 from public.accounting_vat_months v where v.entity_id=p_entity and v.period<>m and v.dins @> jsonb_build_array(jsonb_build_object('number',d->>'number')))
       then raise exception 'DIN ya vinculada.'; end if;
    end loop;
    if evidence is not null and (coalesce(evidence->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or (evidence->>'date')::date not between (f->>'filed')::date and today
      or jsonb_typeof(evidence->'debt') is distinct from 'number' or (evidence->>'debt') !~ '^[0-9]{1,14}$'
      or coalesce(length(trim(evidence->>'reference')),0) not between 3 and 180
      or (evidence-array['date','debt','reference'])<>'{}'::jsonb) then raise exception 'Falta fecha, saldo o referencia de Tesorería.'; end if;
    update public.accounting_vat_months set bank_id=tx,dins=documents,proof=evidence,updated_by=actor,
     updated_at=now(),version=version+1 where entity_id=p_entity and period=m;
   else
    if prev.entry_id is not null then raise exception 'Ya existe un cierre para este F29.'; end if;
    perform 1 from public.accounting_periods where entity_id=p_entity and m>=starts_on and cutoff<=ends_on and status='open' for update;
    if not found then raise exception 'Período no abierto.'; end if;
    debit:=(f->>'debit')::numeric; credits:=(f->>'credits')::numeric; iva:=(f->>'vat')::numeric;
    select coalesce(sum((x->>'amount')::numeric),0) into amount from jsonb_array_elements(prev.dins) x;
    t:=public.accounting_vat_review(p_entity,m,cutoff)->0;
    if item ? 'carryReview' then
     if public.current_role()::text is distinct from 'administrador'
       or public.accounting_has_permission('accounting.reconcile') is not true
       or public.accounting_has_permission('accounting.entry.post') is not true then
       raise exception 'Solo Administración puede incorporar el reajuste del remanente.';
     end if;
     carry_review:=t->'carryReview';
     if item->'carryReview' is distinct from carry_review
       or carry_review->>'posted' is distinct from 'true' or carry_review->>'accountCode' is null
       or (carry_review->>'previous')::numeric is distinct from (t->>'priorCredit')::numeric
       then raise exception 'Verifica el cierre anterior, la UTM y la cuenta de reajuste.'; end if;
     delta:=(carry_review->>'amount')::numeric;
     select id into strict adjustment from public.accounting_accounts
       where entity_id=p_entity and code=carry_review->>'accountCode' and active and allows_posting
        and coalesce(currency,'CLP')='CLP'
        and classification=case when delta>0 then 'vat_indexation_gain' else 'vat_indexation_loss' end
       for share;
    end if;
    -- La diferencia deja constancia en la auditoría, sin editar el pago ni aumentar el crédito.
    if item ? 'dinReview' then
     if public.current_role()::text is distinct from 'administrador'
       or public.accounting_has_permission('accounting.reconcile') is not true
       or public.accounting_has_permission('accounting.entry.post') is not true then
       raise exception 'Solo Administración puede dejar una diferencia DIN en revisión.';
     end if;
     review:=item->'dinReview';
     review_note:=btrim(review->>'reason');
     if jsonb_array_length(prev.dins)<>1 or (f->>'imports')::numeric<=0 or amount<=(f->>'imports')::numeric
       or jsonb_typeof(review->'reason') is distinct from 'string'
       or length(review_note) not between 12 and 180 or review_note ~ '[[:cntrl:]]'
       or length(regexp_replace(review_note,'[[:space:]]','','g'))<8
       or (review-'reason') is distinct from jsonb_build_object(
         'number',prev.dins->0->>'number','paidVat',amount,'appliedVat',(f->>'imports')::numeric)
       then raise exception 'Verifica la DIN, el crédito del F29 y el motivo de la diferencia.'; end if;
     review:=jsonb_build_object('number',prev.dins->0->>'number','paidVat',amount,
       'appliedVat',(f->>'imports')::numeric,'pending',amount-(f->>'imports')::numeric,'reason',review_note);
    end if;
    if debit<=0 or (amount<>(f->>'imports')::numeric and review is null)
      or (t->>'priorDebit')::numeric<>0 or (t->>'bookDebit')::numeric<>debit
      or (t->>'priorCredit')::numeric+delta<>(f->>'carry')::numeric
      or (t->>'bookCredit')::numeric<>credits-(f->>'carry')::numeric
      or exists(select 1 from public.accounting_journal_entries e where e.entity_id=p_entity and e.status not in ('reversed','voided')
        and e.entry_date between m and cutoff and (e.reference='F29 '||(f->>'folio') or e.description ~* '(cierre|liquidaci.n).*(iva|f29)'))
      then raise exception 'Revisar DIN, saldos, arrastre y cierres existentes antes de generar el borrador.'; end if;
    select id into strict a from public.accounting_accounts where entity_id=p_entity and classification='vat_debit' and active and allows_posting;
    lines:=jsonb_build_array(jsonb_build_object('account_id',a,'debit_clp',debit));
    if debit>iva or delta<>0 then
     select id into strict c from public.accounting_accounts where entity_id=p_entity and classification='vat_credit' and active and allows_posting;
    end if;
    if delta<>0 then
     lines:=lines||jsonb_build_array(
      jsonb_build_object('account_id',case when delta>0 then c else adjustment end,'debit_clp',abs(delta),'description','Reajuste de remanente IVA en UTM'),
      jsonb_build_object('account_id',case when delta>0 then adjustment else c end,'credit_clp',abs(delta),'description','Reajuste de remanente IVA en UTM'));
    end if;
    if debit>iva then
     lines:=lines||jsonb_build_array(jsonb_build_object('account_id',c,'credit_clp',debit-iva));
    end if;
    if iva>0 then
     select id into strict payable from public.accounting_accounts where entity_id=p_entity and classification='taxes_payable' and active and allows_posting;
     lines:=lines||jsonb_build_array(jsonb_build_object('account_id',payable,'credit_clp',iva));
    end if;
    draft:=public.accounting_create_journal_entry(jsonb_build_object('entity_id',p_entity,'entry_date',cutoff,
     'reference','F29 '||(f->>'folio'),'description','Cierre IVA '||(f->>'month')||' según F29, sin pago'||
       case when delta=0 then '' else '. Reajuste UTM: '||delta::text||' CLP' end||
       case when review is null then '' else '. DIN '||(review->>'number')||': excedente en revisión' end,
     'idempotency_key','vat-close:'||(f->>'month'),'status','draft','lines',lines),actor);
    update public.accounting_vat_months set entry_id=draft,updated_by=actor,updated_at=now(),version=version+1 where entity_id=p_entity and period=m;
   end if;
  end if;
  insert into public.accounting_audit_events(entity_id,actor_id,action,entity_type,entity_id_text,previous_value,new_value,reason)
   select p_entity,actor,'vat.'||p_action,'vat_month',m::text,to_jsonb(prev),
     to_jsonb(v)||case when review is null then '{}'::jsonb else jsonb_build_object('dinReview',review) end
       ||case when carry_review is null then '{}'::jsonb else jsonb_build_object('carryReview',carry_review) end,review_note
   from public.accounting_vat_months v where entity_id=p_entity and period=m;
  num:=num+1;
 end loop;
 return num;
end $$;
revoke all on function public.accounting_vat_review(uuid,date,date), public.accounting_vat_update(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.accounting_vat_review(uuid,date,date), public.accounting_vat_update(uuid,text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
