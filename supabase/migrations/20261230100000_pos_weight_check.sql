-- TM-2102 (proposed, recommended default, waiter loop r115): a weight typed with a slip (35
-- instead of 0.35 kg).
--
-- One flag (tamal_contracts.pos.SyncFlag): weight_check, on an order with a line of a dish sold
-- by weight that the server first learns of weighing over 5 kg or charging over $2,000.00 (its
-- options included), both strictly (tamal_contracts.money.WEIGHT_CHECK_KG,
-- WEIGHT_CHECK_CENTAVOS). Raised by tamal_pos_core.weight_check when the push arrives and kept;
-- it holds and refuses nothing.

-- As 20261226170000_pos_sold_out_sent.sql, plus the flag at the end.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact',
    'table_cash_cleared', 'duplicate_hand_in', 'tip_not_theirs', 'tip_amount_mismatch',
    'tip_paid_self', 'hand_over_unverified', 'sold_out_sent', 'weight_check']
$$;
