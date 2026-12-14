-- #862: the flag `reference_redacted` (tamal_contracts.pos.SyncFlag, contract v0.45.0).
--
-- The push masks a card number or a CLABE found in a payment's reference (tamal_pos_core.references)
-- and flags the order. The flag is one the database accepts (app.sync_flags, the list that
-- app.is_sync_flags checks on pos_order, pos_shift, pos_cash_movement and pos_pin_session). It holds
-- nothing: app.pos_sales_hold and the held-sales reasons are unchanged, the sale counts as before.

-- As 20261210200000_pos_price_changed_hold.sql part 2, plus reference_redacted after price_changed.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted']
$$;
