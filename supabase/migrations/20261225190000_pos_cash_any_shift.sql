-- TM-1511 (contract v0.98.0, proposed): a cashier receives a waiter's at-table cash charged in
-- another open shift of the same location.
--
-- The receipt is a `cash_in` in the receiving shift B with from_staff_id (the waiter),
-- from_shift_id (the shift A the cash was charged in) and covers_payment_ids (the payments).
-- Until now from_shift_id meant only the cash a closed shift left, and never came with
-- covers_payment_ids.
--
-- 1. The check: from_shift_id may come with covers_payment_ids on a cash_in only (a write-off
--    never covers payments). The table is append-only: one check swapped, no row touched.
-- 2. app.pos_push_left_received: a receipt that covers payments is no receipt of a closed shift's
--    left cash (tamal_pos_core.table_cash.left_received_of), so it is left out.
-- 3. app.pos_push_covered: by payment, the earliest stored receipt covering it, which the push
--    reads before the merge (`PushContext.covered_payments`), so a second receipt of the same
--    payment, in any shift, is flagged duplicate_hand_in. Same scope as pos_push_left_received:
--    the device's own tenant and location. The index serves it.

alter table public.pos_cash_movement drop constraint pos_cash_movement_from_shift_only_late_receipt;
alter table public.pos_cash_movement
  add constraint pos_cash_movement_from_shift_late_or_cross_receipt
  check (from_shift_id is null
         or (from_staff_id is not null and from_shift_id <> shift_id
             and (covers_payment_ids is null or kind = 'cash_in')));

create index pos_cash_movement_covers_idx on public.pos_cash_movement using gin (covers_payment_ids)
  where covers_payment_ids is not null;

-- As 20261225180100_pos_write_off.sql, plus: a receipt that covers payments is not one.
create or replace function app.pos_push_left_received(p_device_id uuid, p_shifts uuid[])
returns table (from_shift_id uuid, from_staff_id uuid, received bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select m.from_shift_id, m.from_staff_id,
           (greatest(0, coalesce(sum(m.amount + coalesce((
              select sum(c.amount) from public.pos_cash_movement c
              where c.tenant_id = m.tenant_id and c.shift_id = m.shift_id and c.corrects_id = m.id
                and c.kind = 'correction'), 0)) filter (where m.kind = 'cash_in'), 0))
            + coalesce(sum(m.amount) filter (
                where m.kind = 'write_off'
                  and not (m.flags && array['permission_missing', 'identity_unverified',
                                            'unknown_staff']::text[])), 0))::bigint
    from public.pos_cash_movement m
    where m.tenant_id = t and m.location_id = loc and m.from_shift_id = any (p_shifts)
      and m.kind in ('cash_in', 'write_off') and m.from_staff_id is not null
      and m.covers_payment_ids is null
    group by m.from_shift_id, m.from_staff_id;
end
$$;

revoke all on function app.pos_push_left_received(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_left_received(uuid, uuid[]) to service_role;

-- By payment, the earliest stored cash_in (by created_at_device, then id) that covers it.
create function app.pos_push_covered(p_device_id uuid, p_payments uuid[])
returns table (payment_id uuid, movement_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select p.id, (
      select m.id from public.pos_cash_movement m
      where m.tenant_id = t and m.location_id = loc and m.kind = 'cash_in'
        and m.covers_payment_ids @> array[p.id]
      order by m.created_at_device, m.id
      limit 1)
    from unnest(p_payments) as p(id)
    where exists (
      select 1 from public.pos_cash_movement m
      where m.tenant_id = t and m.location_id = loc and m.kind = 'cash_in'
        and m.covers_payment_ids @> array[p.id]);
end
$$;

revoke all on function app.pos_push_covered(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_covered(uuid, uuid[]) to service_role;
