-- #1602 (proposed, recommended default; contract v0.125.0): the server checks each table
-- hand-over before it decides whose card tips are whose.
--
-- One flag (tamal_contracts.pos.SyncFlag): hand_over_unverified, on an order with a
-- `waiter_changed` the server does not count toward who held it (marked `unproven` and not
-- vouched for, or whose `from` did not hold the order by the hand-overs counted before it), or
-- whose `assigned_to` is not who the counted hand-overs leave holding it. Worked out by
-- tamal_pos_core.hand_overs on every push; it holds and refuses nothing. The mark on the event is
-- the existing `pos_order_event.unproven` (#1575), so no column changes.

-- As 20261226060000_pos_tip_payout_checks.sql, plus the flag at the end.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact',
    'table_cash_cleared', 'duplicate_hand_in', 'tip_not_theirs', 'tip_amount_mismatch',
    'tip_paid_self', 'hand_over_unverified']
$$;
