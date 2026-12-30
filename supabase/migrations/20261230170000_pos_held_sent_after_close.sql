-- #2170 (proposed, recommended default, waiter loop r134): a dish held "En espera" sent after
-- its bill closed.
--
-- One flag (tamal_contracts.pos.SyncFlag): held_sent_after_close, on an order with a line held
-- "En espera" (`held`) that was sent (`sent_at`) while the order was closed: at or after a
-- `closed` event (or `closed_at`) with no `reopened` event between the two. A closed bill never
-- sends a held dish; an older tablet's close still does. Worked out by
-- tamal_pos_core.line_hold.sent_after_close on every push; it holds and refuses nothing, and no
-- column changes.

-- As 20261226170000_pos_sold_out_sent.sql, plus the flag at the end.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact',
    'table_cash_cleared', 'duplicate_hand_in', 'tip_not_theirs', 'tip_amount_mismatch',
    'tip_paid_self', 'hand_over_unverified', 'sold_out_sent', 'held_sent_after_close']
$$;
