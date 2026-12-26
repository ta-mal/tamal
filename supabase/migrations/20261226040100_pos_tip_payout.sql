-- #1576 (proposed, recommended default "propina-tuya"; contract v0.118.0): the shape of a payout
-- of a waiter's card tips, and the push's reading of what is already paid.
--
-- 1. A `tip_payout` names the waiter (from_staff_id) and at least one card payment whose tip it
--    pays (covers_payment_ids), and no other shift (from_shift_id null); like every movement but
--    a correction it has an amount above 0 and no corrects_id (pos_cash_movement_shape).
--    from_staff_id is for a cash_in, a write_off or a tip_payout now. The table is append-only:
--    two checks are all this does to it; no row is touched. A push never stores a document that
--    breaks them: the contract refuses that shape before.
-- 2. app.pos_push_covered: by payment, the earliest stored receipt or payout naming it, which the
--    push reads before the merge (`PushContext.covered_payments`), so a second payout of the same
--    tip is flagged duplicate_hand_in as a second receipt is
--    (tamal_pos_core.table_cash.covered_payments_of). A payout held as not a cashier's
--    (permission_missing, identity_unverified, unknown_staff) pays nothing, as a held receipt of
--    another shift's cash receives nothing (its cash still left its drawer).

alter table public.pos_cash_movement drop constraint pos_cash_movement_from_staff_only_in;
alter table public.pos_cash_movement
  add constraint pos_cash_movement_from_staff_only_in
  check (from_staff_id is null or kind in ('cash_in', 'write_off', 'tip_payout'));
alter table public.pos_cash_movement
  add constraint pos_cash_movement_tip_payout_names_tips
  check (kind <> 'tip_payout'
         or (from_staff_id is not null and from_shift_id is null
             and coalesce(cardinality(covers_payment_ids), 0) > 0));

-- As 20261225200000_pos_cross_receipt_held_covers.sql, plus: a standing tip_payout names payments
-- too.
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
      where m.tenant_id = t and m.location_id = loc and m.kind in ('cash_in', 'tip_payout')
        and m.covers_payment_ids && p_payments
        and not ((m.kind = 'tip_payout' or m.from_shift_id is not null)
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
