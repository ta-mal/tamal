-- TM-1655: two statements that run on every push read more of the day than the push names
-- (found with TM-1651, #1654). Same rows and same answers as before; only how they are read.
--
-- 1. app.pos_push_folio_twins (once a push) joined the pushed orders with the location's orders
--    on (location, business date, folio) and checked a twin with a second join. While the tables
--    have few statistics (a location that is new, or a day that grew since the last ANALYZE) the
--    planner believes the location holds one order, so it read every order of the location for
--    each one (a nested loop whose join keys became filters): about 380,000 blocks for a push of
--    100 orders onto a day of 1,000. Now it reads the pushed orders by primary key alone (a
--    materialized step, so no location index can be used for them), keeps each distinct
--    (business date, folio) once, and reads only the orders with that exact key. A key held by
--    more than one order has twins, the same as "another order with the pushed one's key exists"
--    before.
--
--    The orders with a key are read by location, business date and folio only: every other index
--    of pos_order starts with tenant_id, so none of them can serve that lookup, and the planner
--    cannot pick one that reads the tenant's or the location's orders when it misjudges their
--    number (it did, with pos_order_table_idx, on (tenant_id) alone). location_id is a location's
--    primary key, so it names one tenant's location (the tenant is still checked). The new index
--    replaces pos_order_folio_idx (tenant_id, location_id, business_date, folio), whose only
--    reader was this function (pos_order_day_id_idx serves the same day prefix), so a write
--    keeps one folio index entry, 16 bytes narrower.
--
-- 2. app.pos_push_order_ids_free (twice an order) probes the document's check, line, payment and
--    event ids by primary key (20261212230000_pos_push_per_order_work.sql), but its plan is kept
--    for the connection: a plan made while a table was small reads the whole table once it grew
--    (a seq scan), at every call. The ids now go into arrays first, and both functions plan their
--    statements on each call (plan_cache_mode = force_custom_plan), with the real ids and the
--    tables' real size, so a large table is read by its primary key. The check that the order is
--    not another location's still runs first.
drop index public.pos_order_folio_idx;
create index pos_order_location_folio_idx on public.pos_order (location_id, business_date, folio);

create or replace function app.pos_push_order_ids_free(p_tenant_id uuid, p_location_id uuid, p_doc jsonb)
returns void
language plpgsql stable set search_path = '' set plan_cache_mode = force_custom_plan
as $$
declare
  t constant uuid := p_tenant_id;
  oid constant uuid := (p_doc ->> 'id')::uuid;
  check_ids uuid[];
  line_ids uuid[];
  payment_ids uuid[];
  event_ids uuid[];
  clash uuid;
begin
  if exists (select 1 from public.pos_order o
             where o.id = oid and (o.tenant_id, o.location_id) is distinct from (t, p_location_id)) then
    raise exception 'pos push: order % belongs to another location', oid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  check_ids := array(select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'checks') j);
  line_ids := array(select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'lines') j);
  payment_ids := array(select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'payments') j);
  event_ids := array(select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'events') j);
  select x.id into clash from (
    select c.id from public.pos_check c
    where c.id = any (check_ids) and (c.tenant_id, c.order_id) is distinct from (t, oid)
    union all
    select l.id from public.pos_order_line l
    where l.id = any (line_ids) and (l.tenant_id, l.order_id) is distinct from (t, oid)
    union all
    select p.id from public.pos_payment p
    where p.id = any (payment_ids) and (p.tenant_id, p.order_id) is distinct from (t, oid)
    union all
    select e.id from public.pos_order_event e
    where e.id = any (event_ids) and (e.tenant_id, e.order_id) is distinct from (t, oid)
  ) x limit 1;
  if clash is not null then
    raise exception 'pos push: id % of order % already belongs to another document', clash, oid
      using errcode = '23505', constraint = 'pos_push_id_taken';
  end if;
end
$$;

create or replace function app.pos_push_folio_twins(p_device_id uuid, p_orders uuid[]) returns setof uuid
language plpgsql security definer set search_path = '' set plan_cache_mode = force_custom_plan
as $$
declare
  t uuid;
  loc uuid;
  twin uuid;
  before jsonb;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  for twin in
    with pushed as materialized (
      select n.tenant_id, n.location_id, n.business_date, n.folio
      from public.pos_order n
      where n.id = any (p_orders)
    ), pushed_key as (
      select distinct k.business_date, k.folio from pushed k
      where k.tenant_id = t and k.location_id = loc
    )
    select s.id
    from pushed_key k
    cross join lateral (
      -- by pos_order_location_folio_idx only; the tenant is checked outside (a window function
      -- keeps that filter out of this scan)
      select o.id, o.tenant_id, o.flags, count(*) over () as orders
      from public.pos_order o
      where o.location_id = loc and o.business_date = k.business_date and o.folio = k.folio
    ) s
    where s.tenant_id = t and s.orders > 1 and not ('duplicate_folio' = any (s.flags))
    order by s.id
  loop
    before := app.pos_order_document(t, twin);
    update public.pos_order o set flags = app.in_flag_order(o.flags || 'duplicate_folio'::text)
    where o.tenant_id = t and o.id = twin;
    perform app.pos_push_audit(t, p_device_id, 'pos_order', twin, before, app.pos_order_document(t, twin));
    return next twin;
  end loop;
end
$$;
