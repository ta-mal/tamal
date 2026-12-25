-- #1496: the flag `duplicate_hand_in` (tamal_contracts.pos.SyncFlag, contract v0.95.0, proposed).
--
-- A receipt of the cash a closed shift left with a waiter (pos_cash_movement.from_shift_id, #1487)
-- that reaches the server when another receipt of the same closed shift and waiter is already
-- stored is stored as sent and flagged (tamal_pos_core.flags_of_cash_movement): two drawers may
-- count the same cash. Nothing is refused or rewritten; the flag holds nothing.

-- As 20261225120000_pos_close_hand_ins_left.sql, plus duplicate_hand_in at the end.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact',
    'table_cash_cleared', 'duplicate_hand_in']
$$;

-- By (closed shift, waiter), what the stored receipts of these closed shifts received, their
-- corrections applied (those in the receipt's shift, the only kind the app writes), never below 0
-- (tamal_pos_core.table_cash.left_received_of): the push reads it before the merge
-- (`PushContext.left_received`). Same scope as `pos_push_documents`: the device's own tenant and
-- location, nothing else. `pos_cash_movement_from_shift_idx` and `pos_cash_movement_shift_idx`
-- serve it.
create function app.pos_push_left_received(p_device_id uuid, p_shifts uuid[])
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
           greatest(0, sum(m.amount + coalesce((
             select sum(c.amount) from public.pos_cash_movement c
             where c.tenant_id = m.tenant_id and c.shift_id = m.shift_id and c.corrects_id = m.id
               and c.kind = 'correction'), 0)))::bigint
    from public.pos_cash_movement m
    where m.tenant_id = t and m.location_id = loc and m.from_shift_id = any (p_shifts)
      and m.kind = 'cash_in' and m.from_staff_id is not null
    group by m.from_shift_id, m.from_staff_id;
end
$$;

revoke all on function app.pos_push_left_received(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_left_received(uuid, uuid[]) to service_role;
