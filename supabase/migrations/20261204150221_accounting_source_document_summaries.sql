begin;

-- Exclude embedded files before REST serializes them. Originals and all financial
-- fields stay untouched; only the existing backend may read this projection.
create view public.accounting_source_document_summaries
with (security_invoker = true) as
select id, entity_id, source_type, source_id, source_key, document_type, external_id,
  folio, counterpart_tax_id, counterpart_name, issued_on, due_on, currency,
  exchange_rate, net_amount, tax_amount, exempt_amount, total_amount, total_clp,
  status, data_quality,
  case when jsonb_typeof(raw_payload) = 'object' then
    raw_payload - 'electronic_document'
      #- '{data,electronic_document}'
      #- '{document,electronic_document}'
      #- '{data,document,electronic_document}'
    else raw_payload end as raw_payload,
  source_created_at, source_updated_at, observed_at, created_at, updated_at,
  foreign_trade_operation_id, documentary_review
from public.accounting_source_documents;

revoke all on public.accounting_source_document_summaries from public, anon, authenticated, service_role;
grant select on public.accounting_source_document_summaries to service_role;
comment on view public.accounting_source_document_summaries is
  'Backend-only financial read model; excludes electronic files without modifying source evidence.';
notify pgrst, 'reload schema';
commit;
