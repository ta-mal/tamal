-- #466 (follow-up of #383, contract 03 section 5.5 rule 8 and section 8): a shift report lists the
-- sales that moved after the shift's count by comparing what the server had when it stored the
-- close with what it has now. An order's end is its earliest `closed` or `cancelled` event, else
-- its closed_at or cancelled_at; events carry a receipt time (pos_order_event.created_at), the two
-- columns did not. So an order ended only by closed_at at the count read as not ended then: a
-- false "came in" row once its own event arrived, and no row when an earlier cancel from another
-- tablet moved it.
--
-- pos_order.end_received_at: `now()` of the write that first stored a closed_at or cancelled_at of
-- the order (an insert of an ended order, or the update that ended it), on the database's clock
-- like the other receipt times. Set only by the trigger below: a writer's value is replaced, and
-- once set it is kept (a reopen, a later or earlier end, a status change). Facts stored by the
-- same push compare equal, so they count as known at the count.
--
-- Existing ended orders get the earliest created_at of their closed or cancelled events (those
-- already count as known by then, so nothing they show changes). One ended before this migration
-- with no such event keeps null through writes that keep its end (a reopen that clears it, then
-- a new end, is stamped then, which is when that end was first stored): its receipt is unknown, and a guess
-- (its last write) could list a false row in a past report; it reads as before #466 (never listed
-- by its columns alone).

alter table public.pos_order add column end_received_at timestamptz;

create function app.pos_order_stamp_end() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (old.end_received_at is not null
                           or old.closed_at is not null or old.cancelled_at is not null) then
    new.end_received_at := old.end_received_at;
  elsif new.closed_at is not null or new.cancelled_at is not null then
    new.end_received_at := now();
  else
    new.end_received_at := null;
  end if;
  return new;
end
$$;
revoke all on function app.pos_order_stamp_end() from public;

-- after guard_fixed_columns, before touch_sync and touch_sync_steps (triggers fire by name)
create trigger stamp_end before insert or update on public.pos_order
  for each row execute function app.pos_order_stamp_end();

-- The fill: user triggers off, so no order takes a new sync number (its document does not change).
alter table public.pos_order disable trigger user;
update public.pos_order o set end_received_at =
  (select min(e.created_at) from public.pos_order_event e
   where e.tenant_id = o.tenant_id and e.order_id = o.id and e.kind in ('closed', 'cancelled'))
where o.closed_at is not null or o.cancelled_at is not null;
alter table public.pos_order enable trigger user;
