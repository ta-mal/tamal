-- TM-535 (follow-ups of #530): less database work for each order of a push.
--
-- 1. One sync number an order per transaction. A push writes an order's row (touch_sync gives it
--    the location's next number), then its checks, lines, payments and events, and each of those
--    statements renumbered the order again (touch_sync_order): about four numbers an order, so
--    four updates of the location's one sync_counter row and four new versions of the order's
--    row, each with its triggers. Those numbers told no device anything. Numbers are handed out
--    under the sync_counter row's lock, held from the first one to the commit, so every number
--    above the one this transaction took first at a location is this transaction's, and no pull
--    can have read it (a pull answers up to the last committed number). An order that already
--    has such a number commits whole, its parts included, at it. So touch_sync_order now
--    renumbers only an order whose number is older than the transaction's first one at its
--    location: a part written in a later transaction still gives the order a new number, and a
--    device that pulled the order before sees the change (contract 03 section 5.5).
--
--    The first number is kept in a transaction-local setting, app.sync_numbered_from_<location
--    id without dashes>, set by touch_sync when the transaction takes its first number there. A
--    subtransaction that rolls back takes its number and its setting back together (and the lock
--    taken in it, when it was the first); a number taken first elsewhere (app.next_sync_seq from
--    another trigger) only makes the setting higher, so fewer orders keep theirs, never more. Only
--    the backend writes these tables (finish_table 'backend'), so only it could set the setting
--    by hand.
--
--    ended_seq and merged_seq (touch_sync_steps) do not move: they are set by the order's own
--    write, never by a renumbering for a part. A hold's change_seq is recorded by the facts,
--    after all the order's parts are written, so it is the order's final number as before.
--
-- 2. The day's sum in app.pos_sales_bounds reads the tenant's POS sources once instead of once
--    for each ticket of the location-day. Same rows, same sum: source.id is unique, so the join
--    it replaces matched at most one source a ticket. The sum is still over the day's tickets
--    for each paid order (O(orders x tickets of the day)); measured in the TM-535 PR.

create or replace function app.touch_sync() returns trigger
language plpgsql set search_path = ''
as $$
declare
  first_here constant text := 'app.sync_numbered_from_' || replace(new.location_id::text, '-', '');
begin
  new.change_seq := app.next_sync_seq(new.tenant_id, new.location_id);
  if coalesce(current_setting(first_here, true), '') = '' then
    perform set_config(first_here, new.change_seq::text, true);
  end if;
  return new;
end
$$;

create or replace function app.touch_sync_order() returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.pos_order o set change_seq = o.change_seq
  where (o.tenant_id, o.id) in (select c.tenant_id, c.order_id from changed_rows c)
    and o.change_seq < coalesce(
      nullif(current_setting('app.sync_numbered_from_' || replace(o.location_id::text, '-', ''), true), '')::bigint,
      9223372036854775807);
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
