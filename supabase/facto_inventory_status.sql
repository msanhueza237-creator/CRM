-- Install before updating the inventory readers. Historical rows stay in place.
-- A repeated source_product_id is not proof of identity. Require a newer
-- snapshot AND a detail, never transfer quantities between SKUs.
create or replace view public.facto_inventory_status
with (security_invoker = true) as
with details as materialized (
  select external_id, upper(btrim(payload->>'sku')) as sku, observed_at,
         nullif(upper(btrim(payload->>'name')), '') as product_name,
         count(*) over (partition by upper(btrim(payload->>'name'))) as name_count
  from public.integration_records
  where provider = 'facto' and resource = 'product_details'
    and nullif(btrim(payload->>'product_id'), '') = external_id
    and nullif(btrim(payload->>'sku'), '') is not null
), snapshots as materialized (
  select id, provider, resource, external_id, payload, observed_at, updated_at,
         upper(btrim(payload->>'sku')) as sku,
         nullif(btrim(payload->>'source_product_id'), '') as product_id,
         nullif(upper(btrim(payload->>'name')), '') as product_name
  from public.integration_records
  where provider = 'facto' and resource = 'inventory_snapshots'
    and nullif(btrim(payload->>'sku'), '') is not null
), replacements as (
  select d.*, n.product_id, n.observed_at as snapshot_at
  from details d
  join snapshots n on n.sku = d.sku
)
select s.id, s.provider, s.resource, s.external_id, s.payload, s.observed_at, s.updated_at,
       not (
         owner.external_id is not null and owner.observed_at > s.observed_at
         and owner.sku <> s.sku
         and not exists (select 1 from details active where active.sku = s.sku)
         and exists (
           select 1 from replacements r
           where r.snapshot_at > s.observed_at and r.observed_at > s.observed_at
             and (
               (r.external_id = s.product_id and r.product_id = s.product_id
                and not exists (
                  select 1 from snapshots other
                  where other.product_id = s.product_id and other.sku not in (s.sku, r.sku)
                ))
               or (r.product_name = s.product_name and r.name_count = 1)
             )
         )
       ) as is_current
from snapshots s
left join details owner on owner.external_id = s.product_id;

revoke all on public.facto_inventory_status from public, anon, authenticated, service_role;
grant select on public.facto_inventory_status to authenticated, service_role;
