-- TM-535 (follow-ups of #530): less database work for each order of a push.
--
-- 1. One sync number an order per transaction. A push writes an order's row (touch_sync gives it
--    the location's next number), then its checks, lines, payments and events, and each of those
--    statements renumbered the order again (touch_sync_order): about four numbers an order, so
--    four updates of the location's one sync_counter row and four new versions of the order's
--    row, each with its triggers. Those numbers told no device anything. Numbers are handed out
--    under the sync_counter row's lock, held from the first one to the commit, so every number
--    from the first one a transaction took at a location is that transaction's, and no pull can
--    have read it (a pull answers up to the last committed number). An order that already has
--    such a number commits whole, its parts included, at it. So touch_sync_order now renumbers
--    only an order whose number is older than its transaction's first one at its location: a
--    part written in a later transaction still gives the order a new number, and a device that
--    pulled the order before sees the change (contract 03 section 5.5).
--
--    The counter keeps which transaction took its last number (xact_id, the top-level
--    transaction id, with xact_started, when that transaction started) and the first number that
--    transaction took there (xact_first_seq), all set by app.next_sync_seq. A subtransaction that
--    rolls back takes them back with its number. Only the backend may write the counter
--    (finish_table 'backend'), and a value can only matter to the transaction it names: one left
--    by an older transaction never matches a newer one. The start time is there because a
--    transaction id alone can come back: a logical dump restored into a new cluster keeps the
--    stored ids while the new cluster counts from lower ones; no transaction started after the
--    restore has an older start time.
--
--    The order's own write still takes a number every time (touch_sync is unchanged), so
--    ended_seq and merged_seq (touch_sync_steps) are set as before; they never moved with a
--    renumbering for a part. A hold's change_seq is recorded by the facts after all the order's
--    parts are written, so it is the order's final number, as before.
--
-- 2. The day's sum in app.pos_sales_bounds reads the tenant's POS sources once instead of once
--    for each ticket of the location-day. Same rows, same sum: source.id is unique, so the join
--    it replaces matched at most one source a ticket. The sum is still over the day's tickets
--    for each paid order (O(orders x tickets of the day)); measured in the TM-535 PR.
--
-- 3. app.pos_push_order_ids_free (twice an order) looks up the document's check, line, payment
--    and event ids through their primary keys (= any (array(...))). Written as in (subquery), the
--    planner guessed 100 ids from the jsonb and read the whole of each table when it was small,
--    for every tenant: its cost grew with the tables, not the push. Same rows, same answer.

alter table public.sync_counter
  add column xact_id xid8, add column xact_started timestamptz, add column xact_first_seq bigint;
select app.tag('public.sync_counter', 'unit=sequence', array['xact_first_seq']);

create or replace function app.next_sync_seq(p_tenant_id uuid, p_location_id uuid) returns bigint
language sql set search_path = ''
as $$
  insert into public.sync_counter as c (tenant_id, location_id, last_seq, xact_id, xact_started, xact_first_seq)
  values (p_tenant_id, p_location_id, 1, pg_current_xact_id(), now(), 1)
  on conflict (tenant_id, location_id) do update
    set last_seq = c.last_seq + 1,
        xact_first_seq = case when c.xact_id = pg_current_xact_id() and c.xact_started = now()
                              then c.xact_first_seq else c.last_seq + 1 end,
        xact_id = pg_current_xact_id(),
        xact_started = now()
  returning c.last_seq
$$;

create or replace function app.touch_sync_order() returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.pos_order o set change_seq = o.change_seq
  where (o.tenant_id, o.id) in (select c.tenant_id, c.order_id from changed_rows c)
    and not exists (select 1 from public.sync_counter s
                    where s.tenant_id = o.tenant_id and s.location_id = o.location_id
                      and s.xact_id = pg_current_xact_id() and s.xact_started = now()
                      and o.change_seq >= s.xact_first_seq);
  return null;
end
$$;

create or replace function app.pos_sales_bounds(p_tenant_id uuid, p_location_id uuid, p_day date, p_ticket_id uuid, p_facts jsonb)
returns text
language sql stable set search_path = ''
as $$
  select case
    when exists (select 1 from jsonb_array_elements(p_facts -> 'lines') j
                 where abs((j ->> 'qty')::numeric) > 9999)
      then 'a line quantity is above 9999'
    when exists (select 1 from jsonb_array_elements(p_facts -> 'lines') j
                 where abs((j ->> 'unit_price')::numeric) > 10000000)
      then 'a unit price is above 100,000.00 pesos'
    when exists (select 1 from jsonb_array_elements(p_facts -> 'lines') j
                 where abs((j ->> 'net')::numeric + (j ->> 'discount')::numeric) > 100000000)
      then 'a line is above 1,000,000.00 pesos'
    when abs((p_facts ->> 'total')::numeric) > 100000000 or abs((p_facts ->> 'tip')::numeric) > 100000000
         or exists (select 1 from jsonb_array_elements(p_facts -> 'payments') j
                    where abs((j ->> 'amount')::numeric) > 100000000 or abs((j ->> 'tip')::numeric) > 100000000)
      then 'the ticket is above 1,000,000.00 pesos'
    when p_facts ->> 'status' = 'paid'
         and (p_facts ->> 'total')::numeric + coalesce((
               select sum(s.total) from public.sale_ticket s
               where s.tenant_id = p_tenant_id and s.location_id = p_location_id and s.business_date = p_day
                 and s.status = 'paid' and s.id <> p_ticket_id
                 and s.source_id = any (array(select o.id from public.source o
                                              where o.tenant_id = p_tenant_id and o.kind = 'mermia_pos'))), 0)
             > 1000000000
      then 'the location''s POS sales of the day would be above 10,000,000.00 pesos'
  end
$$;

create or replace function app.pos_push_order_ids_free(p_tenant_id uuid, p_location_id uuid, p_doc jsonb)
returns void
language plpgsql stable set search_path = ''
as $$
declare
  t constant uuid := p_tenant_id;
  oid constant uuid := (p_doc ->> 'id')::uuid;
  clash uuid;
begin
  if exists (select 1 from public.pos_order o
             where o.id = oid and (o.tenant_id, o.location_id) is distinct from (t, p_location_id)) then
    raise exception 'pos push: order % belongs to another location', oid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  select x.id into clash from (
    select c.id from public.pos_check c
    where c.id = any (array(select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'checks') j))
      and (c.tenant_id, c.order_id) is distinct from (t, oid)
    union all
    select l.id from public.pos_order_line l
    where l.id = any (array(select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'lines') j))
      and (l.tenant_id, l.order_id) is distinct from (t, oid)
    union all
    select p.id from public.pos_payment p
    where p.id = any (array(select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'payments') j))
      and (p.tenant_id, p.order_id) is distinct from (t, oid)
    union all
    select e.id from public.pos_order_event e
    where e.id = any (array(select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'events') j))
      and (e.tenant_id, e.order_id) is distinct from (t, oid)
  ) x limit 1;
  if clash is not null then
    raise exception 'pos push: id % of order % already belongs to another document', clash, oid
      using errcode = '23505', constraint = 'pos_push_id_taken';
  end if;
end
$$;
