-- TM-1521 (contract v0.99.0, follow-up of TM-1511 "cualquier-turno", proposed): a shift closed on
-- a tablet that had not pulled another open shift's receipt of a waiter's cash yet lists that cash
-- as left with her (pos_shift.close_hand_ins_left). The close now says what other drawers had
-- received of her cash as it knew it (HandInLeft.received_elsewhere, inside the jsonb: no column);
-- what they received above that is not left with her (tamal_pos_core.table_cash.left_by_close),
-- so a later receipt of the closed corte's cash above the rest is flagged duplicate_hand_in.
--
-- app.pos_push_cross_received: by (shift charged in, waiter), what the standing receipts of her
-- cash there in other shifts received (tamal_pos_core.table_cash.cross_received_of): cash_in rows
-- with from_shift_id and covers_payment_ids that none of the held flags marks (CROSS_HELD_BY),
-- plus their corrections in the receipt's shift that none marks either, never below 0. The push
-- reads it before the merge (`PushContext.cross_received`). Same scope as pos_push_left_received:
-- the device's own tenant and location.

create function app.pos_push_cross_received(p_device_id uuid, p_shifts uuid[])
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
               and c.kind = 'correction'
               and not (c.flags && array['permission_missing', 'identity_unverified',
                                         'unknown_staff']::text[])), 0)))::bigint
    from public.pos_cash_movement m
    where m.tenant_id = t and m.location_id = loc and m.from_shift_id = any (p_shifts)
      and m.kind = 'cash_in' and m.from_staff_id is not null
      and m.covers_payment_ids is not null
      and not (m.flags && array['permission_missing', 'identity_unverified',
                                'unknown_staff']::text[])
    group by m.from_shift_id, m.from_staff_id;
end
$$;

revoke all on function app.pos_push_cross_received(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_cross_received(uuid, uuid[]) to service_role;
