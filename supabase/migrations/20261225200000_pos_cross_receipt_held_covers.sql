-- TM-1524 (review leftovers of TM-1511, "cualquier-turno", proposed): a receipt in one open shift
-- of a waiter's cash charged into another (cash_in with from_shift_id and covers_payment_ids) that
-- the server flagged as not a cashier's (permission_missing, identity_unverified, unknown_staff:
-- tamal_pos_core.table_cash.CROSS_HELD_BY) receives nothing in the shift it names, so it covers no
-- payment either: a manager's redo of it is no second receipt (no duplicate_hand_in).
-- tamal_pos_core.table_cash.covered_payments_of. The shift's own receipt (no from_shift_id) still
-- covers what it names, flagged or not, as it counts there.
--
-- As 20261225190000_pos_cash_any_shift.sql, plus: a held receipt of another shift's cash is none.

create or replace function app.pos_push_covered(p_device_id uuid, p_payments uuid[])
returns table (payment_id uuid, movement_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    with covering as (
      select m.id, m.covers_payment_ids, m.created_at_device
      from public.pos_cash_movement m
      where m.tenant_id = t and m.location_id = loc and m.kind = 'cash_in'
        and m.covers_payment_ids && p_payments
        and not (m.from_shift_id is not null
                 and m.flags && array['permission_missing', 'identity_unverified',
                                      'unknown_staff']::text[]))
    select p.id, (
      select c.id from covering c
      where c.covers_payment_ids @> array[p.id]
      order by c.created_at_device, c.id
      limit 1)
    from unnest(p_payments) as p(id)
    where exists (select 1 from covering c where c.covers_payment_ids @> array[p.id]);
end
$$;

revoke all on function app.pos_push_covered(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_covered(uuid, uuid[]) to service_role;
