-- #1591 (proposed, recommended default; contract v0.123.0): the server checks a payout of a
-- waiter's card tips (`tip_payout`, #1576) against the tips it names.
--
-- 1. Three flags (tamal_contracts.pos.SyncFlag), set on a payout when it arrives and kept:
--    tip_not_theirs (it names a payment the server holds that is not a card tip of the waiter
--    it pays, or one of another location), tip_amount_mismatch (its amount is not the sum of the
--    tips it names) and tip_paid_self (the cashier paid herself, nobody else authorized it).
--    None holds or refuses it: its cash left the drawer. The table is append-only: no row is
--    touched.
-- 2. app.pos_push_covered reads receipts only again (as 20261225200000): a payout is matched
--    against payouts, so a payout naming a waiter's cash payment never makes the cashier's later
--    honest receipt of that cash `duplicate_hand_in`.
-- 3. app.pos_push_tip_payouts: the stored payouts naming the payments a push's payouts name,
--    and app.pos_push_tip_orders: the order of each such payment held here (or only that it is
--    held in another location of the tenant). The push reads them before the merge
--    (`PushContext.tip_payouts`, `tip_orders`, `tips_elsewhere`); whose tip each payment is, and
--    so whether a payout pays it, is worked out in tamal_pos_core.tip_payout, not here.

-- As 20261225170000_pos_duplicate_hand_in.sql, plus the three flags at the end.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact',
    'table_cash_cleared', 'duplicate_hand_in', 'tip_not_theirs', 'tip_amount_mismatch',
    'tip_paid_self']
$$;

-- As 20261225200000_pos_cross_receipt_held_covers.sql: receipts only.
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

-- The ids of the stored payouts of the device's own tenant and location that name any of these
-- payments, held or not (the push reads their flags: a held one pays nothing).
-- `pos_cash_movement_covers_idx` serves it.
create function app.pos_push_tip_payouts(p_device_id uuid, p_payments uuid[])
returns table (movement_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select m.id from public.pos_cash_movement m
    where m.tenant_id = t and m.location_id = loc and m.kind = 'tip_payout'
      and m.covers_payment_ids && p_payments
    order by m.id;
end
$$;

-- For each of these payments the server holds in the device's tenant: its order when it is of
-- the device's location (`here`), else null and here false (another location's order is never
-- named to this device). A payment it does not hold is not listed. The payment's primary key
-- serves it.
create function app.pos_push_tip_orders(p_device_id uuid, p_payments uuid[])
returns table (payment_id uuid, order_id uuid, here boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select p.id, case when p.location_id = loc then p.order_id end, p.location_id = loc
    from public.pos_payment p
    where p.tenant_id = t and p.id = any(p_payments)
    order by p.id;
end
$$;

revoke all on function app.pos_push_covered(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_covered(uuid, uuid[]) to service_role;
revoke all on function app.pos_push_tip_payouts(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_tip_payouts(uuid, uuid[]) to service_role;
revoke all on function app.pos_push_tip_orders(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_tip_orders(uuid, uuid[]) to service_role;
