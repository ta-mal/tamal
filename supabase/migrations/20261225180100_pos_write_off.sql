-- #1502 (proposed, recommended default "dar-por-perdido"; contract v0.96.0): the shape of a
-- write-off of a closed shift's left cash, and what the push reads as accounted for.
--
-- 1. A `write_off` names the waiter and the closed shift (from_staff_id, from_shift_id; never its
--    own shift and never covers_payment_ids, as pos_cash_movement_from_shift_only_late_receipt
--    already says) and, like every movement but a correction, has an amount above 0 and no
--    corrects_id (pos_cash_movement_shape). from_staff_id is for a cash_in or a write_off now.
--    The table is append-only: two checks are all this does to it; no row is touched. A push
--    never stores a document that breaks them: the contract refuses that shape before.
-- 2. app.pos_push_left_received: what the stored receipts of a closed shift's cash received
--    (their corrections applied, never below 0), plus now (#1502) what standing write-offs of it
--    wrote off, by (closed shift, waiter) (tamal_pos_core.table_cash.left_received_of): a
--    write-off after a receipt of the same cash, or a receipt after a write-off, is flagged
--    duplicate_hand_in. A write-off is never corrected, and one the server flagged as not a
--    manager's (tamal_pos_core.table_cash.WRITE_OFF_HELD_BY: permission_missing,
--    identity_unverified, unknown_staff) writes off nothing.

alter table public.pos_cash_movement drop constraint pos_cash_movement_from_staff_only_in;
alter table public.pos_cash_movement
  add constraint pos_cash_movement_from_staff_only_in
  check (from_staff_id is null or kind in ('cash_in', 'write_off'));
alter table public.pos_cash_movement
  add constraint pos_cash_movement_write_off_names_cash
  check (kind <> 'write_off' or (from_staff_id is not null and from_shift_id is not null));

-- As 20261225170000_pos_duplicate_hand_in.sql, plus the standing write-offs beside the receipts.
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
    group by m.from_shift_id, m.from_staff_id;
end
$$;

revoke all on function app.pos_push_left_received(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_left_received(uuid, uuid[]) to service_role;
