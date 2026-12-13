-- #476 (follow-up of #466, contract 03 section 5.5 rule 8 and section 8 (b)): a shift report's moved
-- sales rebuild an order as the server had it at the shift's count. Since #466 the server keeps when
-- it first stored an order's closed_at or cancelled_at (pos_order.end_received_at), but not what they
-- were: an order whose end is only those columns, and whose closed_at, cancelled_at or status changed
-- after the count (another tablet pushes an earlier closed_at; a reopen), was read as it is now.
--
-- pos_order.end_history: the order's status, closed_at and cancelled_at each time a write changed
-- them once the order has an end receipt (end_received_at), with the database's clock of that write
-- (`received`, now(), the clock of every other receipt time), oldest first:
--   [{"received": ..., "status": ..., "closed_at": ..., "cancelled_at": ...}, ...]
-- Set only by the stamp_end trigger below: a writer's value is replaced. The report takes the entry
-- received last by the shift's close_received_at. At most 32 entries: a 33rd change empties it for
-- good, and the order is then read with its columns as they are now, as before #476 (only a tablet
-- that keeps rewriting one order's end gets there; dropping any one entry instead would let it
-- choose what a past count reads).
--
-- Existing orders with an end receipt get one entry: their columns as they are now, at that receipt,
-- which is how #466 read them. One with no end receipt (ended before #466 with no end event) gets
-- none while it stays without one, and reads as before.

alter table public.pos_order add column end_history jsonb not null default '[]'::jsonb;

-- As 20261211160000_pos_order_end_received.sql, plus end_history.
create or replace function app.pos_order_stamp_end() returns trigger
language plpgsql set search_path = ''
as $$
declare
  kept jsonb;
begin
  if tg_op = 'UPDATE' and (old.end_received_at is not null
                           or old.closed_at is not null or old.cancelled_at is not null) then
    new.end_received_at := old.end_received_at;
  elsif new.closed_at is not null or new.cancelled_at is not null then
    new.end_received_at := now();
  else
    new.end_received_at := null;
  end if;
  kept := case when tg_op = 'UPDATE' then old.end_history else '[]'::jsonb end;
  if new.end_received_at is not null
     and (tg_op = 'INSERT' or old.end_received_at is null
          or (jsonb_array_length(kept) > 0
              and (new.status, new.closed_at, new.cancelled_at)
                  is distinct from (old.status, old.closed_at, old.cancelled_at))) then
    if jsonb_array_length(kept) >= 32 then
      kept := '[]'::jsonb;  -- full: read as now from here on (see the header)
    else
      kept := kept || jsonb_build_array(jsonb_build_object(
        'received', now(), 'status', new.status, 'closed_at', new.closed_at,
        'cancelled_at', new.cancelled_at));
    end if;
  end if;
  new.end_history := kept;
  return new;
end
$$;
revoke all on function app.pos_order_stamp_end() from public;

-- The fill: user triggers off, so no order takes a new sync number (its document does not change).
alter table public.pos_order disable trigger user;
update public.pos_order o set end_history = jsonb_build_array(jsonb_build_object(
  'received', o.end_received_at, 'status', o.status, 'closed_at', o.closed_at,
  'cancelled_at', o.cancelled_at))
where o.end_received_at is not null;
alter table public.pos_order enable trigger user;
