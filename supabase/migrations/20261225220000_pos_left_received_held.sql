-- TM-1527 (proposed): a receipt of the cash a closed shift left with a waiter, or a correction of
-- one, that the server flagged as not known to be a manager's (`permission_missing`,
-- `identity_unverified`, `unknown_staff`: tamal_pos_core.table_cash.left_stands) receives nothing
-- in that closed shift, as a held write-off writes off nothing. app.pos_push_left_received leaves
-- them out too (tamal_pos_core.table_cash.left_received_of), so a manager's redo of a held receipt
-- is no duplicate_hand_in.

-- As 20261225190000_pos_cash_any_shift.sql, plus: held receipts and corrections are not counted.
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
                and c.kind = 'correction'
                and not (c.flags && array['permission_missing', 'identity_unverified',
                                          'unknown_staff']::text[])), 0))
              filter (where m.kind = 'cash_in'), 0))
            + coalesce(sum(m.amount) filter (where m.kind = 'write_off'), 0))::bigint
    from public.pos_cash_movement m
    where m.tenant_id = t and m.location_id = loc and m.from_shift_id = any (p_shifts)
      and m.kind in ('cash_in', 'write_off') and m.from_staff_id is not null
      and m.covers_payment_ids is null
      and not (m.flags && array['permission_missing', 'identity_unverified',
                                'unknown_staff']::text[])
    group by m.from_shift_id, m.from_staff_id;
end
$$;
revoke all on function app.pos_push_left_received(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_left_received(uuid, uuid[]) to service_role;
