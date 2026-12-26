-- #1539 items 4 and 7 (proposed, recommended default; contract v0.126.0, rule text only): the
-- server's own receipt of a line's void. The push merge orders a take-off against the fold that
-- copied the dish, and against the carry of that take-off, by the database's clock where the
-- tablets' stamps cannot (`tamal_pos_core.fold_receipts`):
--   pos_order_line.void_received_at  when the void the row holds was stored: set by the trigger
--                                    below with the transaction's clock, again whenever another
--                                    void replaces it (a proven earlier void, rule 2c), and never
--                                    by a device (the push's upsert does not name it)
--   pos_order_event.created_at       when an event was first stored (already there)
-- A receipt is a time, not a unit: nothing to tag with app.tag (docs/tamal/02-data-model.md 3.4).

alter table public.pos_order_line add column void_received_at timestamptz;

create function app.pos_order_line_stamp_void_received() returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- Set with the void, and again whenever another void replaces it (the merge keeps the earliest
  -- and a proven earlier void replaces a held one, #620): the receipt is of the void the row
  -- holds, so a replacing void never inherits an older receipt. The same void written again keeps
  -- it. `guard_fact_update` runs before this trigger (by name) and sees the column unchanged; a
  -- writer's own value is overwritten here.
  if new.void_at is null then
    new.void_received_at := null;
  elsif tg_op = 'INSERT' or old.void_received_at is null
      or (old.void_at, old.void_by, old.void_authorized_by, old.void_authorization_proof,
          old.void_reason_code, old.void_note, old.void_was_prepared)
         is distinct from
         (new.void_at, new.void_by, new.void_authorized_by, new.void_authorization_proof,
          new.void_reason_code, new.void_note, new.void_was_prepared) then
    -- TODO: #1617 `now()` is the transaction's start, as an event's `created_at`; stamp both
    -- after the order's lock (or with `clock_timestamp()`) so two waiting pushes keep their order.
    new.void_received_at := now();
  else
    new.void_received_at := old.void_received_at;
  end if;
  return new;
end
$$;
create trigger stamp_void_received before insert or update on public.pos_order_line
  for each row execute function app.pos_order_line_stamp_void_received();

-- Voids stored before this migration have no receipt (null) until their row is next written,
-- which stamps that write's time: a late bound, never an early one, so it can only read a
-- take-off as stored later than it was. Until then the merge judges them by their stamps alone,
-- as before. A guess such as the line's own `created_at` could read a take-off as stored before a
-- fold it came after.

-- When the server stored the void each line of the orders a push names holds, and first stored
-- each of their `merged_in` events, by its own clock. Same scope as `pos_push_documents`: the device's
-- own tenant and location, nothing else.
create function app.pos_push_fold_receipts(p_device_id uuid, p_orders uuid[])
returns table (kind text, id uuid, received_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select 'void'::text, l.id, l.void_received_at
    from public.pos_order_line l
    where l.order_id = any (p_orders) and l.tenant_id = t and l.location_id = loc
      and l.void_received_at is not null
    union all
    select 'event'::text, e.id, e.created_at
    from public.pos_order_event e
    where e.order_id = any (p_orders) and e.tenant_id = t and e.location_id = loc
      and e.kind = 'merged_in';
end
$$;

revoke all on function app.pos_push_fold_receipts(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_fold_receipts(uuid, uuid[]) to service_role;
