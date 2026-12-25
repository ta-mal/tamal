-- TM-1521 (contract v0.100.0, proposed, recommended default "como-el-corte", follow-up of TM-1511
-- "cualquier-turno"): a shift closed before another open shift's receipt of a waiter's cash
-- reached the closing tablet lists that cash as left with her (pos_shift.close_hand_ins_left).
-- Since v0.100.0 the close lists her payments with their worth (HandInLeft.payments, short,
-- spare, inside the jsonb: no column), so what it left is read as the shift's corte reads it now
-- (tamal_pos_core.left_cash.left_by_close): a receipt of that cash above it, or such a late
-- receipt once it was received, is flagged duplicate_hand_in.
--
-- app.pos_push_cross_receipts: the ids of the location's receipts of a waiter's cash charged
-- into one of p_shifts (cash_in with from_shift_id and covers_payment_ids:
-- tamal_pos_core.table_cash.is_cross_receipt) and of the corrections in the receipt's shift that
-- point at them, flagged or not (the push reads their flags: a held one counts for nothing). The
-- push loads those documents with app.pos_push_documents before the merge
-- (`PushContext.cross_receipts`). Same scope as pos_push_left_received: the device's own tenant
-- and location (from_shift_id has no foreign key). The (tenant_id, from_shift_id) and
-- (tenant_id, shift_id) indexes serve it.

create function app.pos_push_cross_receipts(p_device_id uuid, p_shifts uuid[])
returns table (id uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    with r as (
      select m.id, m.shift_id from public.pos_cash_movement m
      where m.tenant_id = t and m.location_id = loc and m.from_shift_id = any (p_shifts)
        and m.kind = 'cash_in' and m.from_staff_id is not null
        and m.covers_payment_ids is not null
    )
    select r.id from r
    union
    select c.id from public.pos_cash_movement c
      join r on c.shift_id = r.shift_id and c.corrects_id = r.id
    where c.tenant_id = t and c.location_id = loc and c.kind = 'correction';
end
$$;

revoke all on function app.pos_push_cross_receipts(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_cross_receipts(uuid, uuid[]) to service_role;
