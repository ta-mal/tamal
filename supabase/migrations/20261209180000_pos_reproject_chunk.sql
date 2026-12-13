-- TM-373: the hourly re-project lists a chunk of orders in one call and takes the sync lock once.
--
-- The job re-projected one order a call: app.pos_sales_orders took the location's sync lock
-- (app.lock_sync, an upsert of its sync_counter row), then app.pos_reproject_order took it again.
-- Per order that was two round trips and two row versions of the one row every push reads.
--
-- 1. app.pos_lock_sync_once(tenant, location) takes the sync lock unless this transaction already
--    wrote the location's counter row (the row's xmin is this transaction's id): the lock is held
--    until the transaction ends, so asked again it does nothing. It reads the row, never a setting
--    a caller could set. Inside a savepoint the row's xmin is the savepoint's id, so there it just
--    locks again, as before. Not callable by a session or the backend: only through the functions
--    below.
-- 2. app.pos_sales_orders and app.pos_reproject_order (same signatures and behaviour as in
--    20261208200000_pos_sales_facts.sql section 4 and 5) take the lock through it: a transaction
--    that lists orders and then re-projects each one locks the location once, not once per order.
--    A call that is the first in its transaction locks exactly as before.
-- 3. app.pos_sales_orders_of(tenant, order ids) lists those stored orders as contract JSON, under
--    the sync lock of each location they belong to (in id order, as app.pos_sales_orders does),
--    in the order of a re-project of their day: business date, then id. An id that is not an order
--    of the tenant is left out.

-- 1. The lock, once per transaction ---------------------------------------------------------------

create function app.pos_lock_sync_once(p_tenant_id uuid, p_location_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.sync_counter c
                 where c.tenant_id = p_tenant_id and c.location_id = p_location_id
                   and c.xmin::text = pg_current_xact_id()::xid::text) then
    perform app.lock_sync(p_tenant_id, p_location_id);
  end if;
end
$$;

-- 2. The two functions take it -------------------------------------------------------------------

create or replace function app.pos_reproject_order(p_tenant_id uuid, p_order_id uuid, p_facts jsonb) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  loc uuid;
begin
  select o.location_id into loc from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    raise exception 'pos facts: order % is not an order of this tenant', p_order_id
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  perform app.pos_lock_sync_once(p_tenant_id, loc);
  return app.pos_sales_project(p_tenant_id, loc, p_order_id, p_facts);
end
$$;

create or replace function app.pos_sales_orders(p_tenant_id uuid, p_order_id uuid, p_location_id uuid, p_from date, p_to date)
returns table (id uuid, document text)
language plpgsql security definer set search_path = ''
as $$
declare
  l uuid;
begin
  for l in
    select distinct o.location_id from public.pos_order o
    where o.tenant_id = p_tenant_id and (p_order_id is null or o.id = p_order_id)
      and (p_location_id is null or o.location_id = p_location_id)
      and (p_from is null or o.business_date >= p_from) and (p_to is null or o.business_date <= p_to)
    order by 1
  loop
    perform app.pos_lock_sync_once(p_tenant_id, l);
  end loop;
  return query
    select o.id, app.pos_order_document(p_tenant_id, o.id)::text from public.pos_order o
    where o.tenant_id = p_tenant_id and (p_order_id is null or o.id = p_order_id)
      and (p_location_id is null or o.location_id = p_location_id)
      and (p_from is null or o.business_date >= p_from) and (p_to is null or o.business_date <= p_to)
    order by o.business_date, o.id;
end
$$;

-- 3. A chunk's orders in one call ------------------------------------------------------------------

create function app.pos_sales_orders_of(p_tenant_id uuid, p_order_ids uuid[])
returns table (id uuid, document text)
language plpgsql security definer set search_path = ''
as $$
declare
  l uuid;
begin
  for l in
    select distinct o.location_id from public.pos_order o
    where o.tenant_id = p_tenant_id and o.id = any(p_order_ids)
    order by 1
  loop
    perform app.pos_lock_sync_once(p_tenant_id, l);
  end loop;
  return query
    select o.id, app.pos_order_document(p_tenant_id, o.id)::text from public.pos_order o
    where o.tenant_id = p_tenant_id and o.id = any(p_order_ids)
    order by o.business_date, o.id;
end
$$;

revoke all on function
  app.pos_lock_sync_once(uuid, uuid), app.pos_sales_orders_of(uuid, uuid[])
  from public;
grant execute on function app.pos_sales_orders_of(uuid, uuid[]) to service_role;
