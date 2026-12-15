-- #903: the flag `device_qr_fact` (tamal_contracts.pos.SyncFlag, contract v0.52.0).
--
-- A `qr` payment, a `qr_checkout_*` event or a reversal of a `qr` payment that a device pushes is
-- kept and flagged `permission_missing` (contract 5.10). The merge now also marks the order
-- `device_qr_fact`, a flag that stays with the order, so the hold on that fact lasts as long as the
-- fact does and no unrelated `permission_missing` is kept by it. The flag is one the database
-- accepts (app.sync_flags, the list app.is_sync_flags checks on pos_order, pos_shift,
-- pos_cash_movement and pos_pin_session). It holds nothing itself: app.pos_sales_hold and the held-sales
-- reasons are unchanged, because the order is `permission_missing` whenever it carries this one.

-- As 20261216160000_pos_reference_redacted_flag.sql, plus device_qr_fact after reference_redacted.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact']
$$;
