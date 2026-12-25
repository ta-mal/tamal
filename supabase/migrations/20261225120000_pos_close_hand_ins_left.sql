-- TM-1474 (proposed, recommended default; contract v0.92.0): the gaps the review of #1449 left.
--
-- 1. pos_shift.close_hand_ins_left (tamal_contracts.pos.ShiftClose.hand_ins_left): the cash each
--    waiter still held at the table when the device closed, as its corte listed it. Part of the
--    close, so set once with it (the guard lets it change only with the close, as
--    20261216150000_pos_shift_close_float.sql's float). Null: nothing left, an open shift, or a
--    close from before v0.92.0; the document gives it back as an empty list. `received` and
--    `recount` are the closes as sent (jsonb), so they carry it with no change here.
-- 2. The flag `table_cash_cleared` (tamal_contracts.pos.SyncFlag): a new payment the device marked
--    `at_table` that the server stored as plain drawer cash. It holds nothing.
--
-- pos_push_write_shift is its latest definition with the column added, made on the text the
-- database holds (`pg_get_functiondef`), as 20261225100000_pos_waiter_cash_handin.sql did, so
-- nothing else in it can drift; it raises if a patched text is not found.

-- 1. The column ---------------------------------------------------------------------------------

alter table public.pos_shift
  add column close_hand_ins_left jsonb,
  add constraint pos_shift_close_hand_ins_left check (
    close_hand_ins_left is null
    or (status = 'closed' and jsonb_typeof(close_hand_ins_left) = 'array'));
select app.tag('public.pos_shift', 'shape=list of tamal_contracts.pos.HandInLeft',
               array['close_hand_ins_left']);

-- As 20261216150000_pos_shift_close_float.sql, plus the column in the close's list.
drop trigger guard_fact_update on public.pos_shift;
create trigger guard_fact_update before update on public.pos_shift
  for each row execute function app.guard_fact_update(
    'business_date,expected_cash,difference,flags,client_updated_at,change_seq,received,recount,'
      'resolved_at,resolved_by,resolved_opening_float,resolved_counted_cash,resolved_reason,resolved_reason_by',
    'closed_at:status,closed_at,closed_by,counted,counted_cash,device_expected_cash,close_note,close_recount_reason,'
      'close_opening_float,close_hand_ins_left');

-- The close in the document: as 20261216150000_pos_shift_close_float.sql, plus `hand_ins_left`.
create or replace function app.pos_shift_close_value(s public.pos_shift) returns jsonb
language sql immutable set search_path = ''
as $$
  select case when s.closed_at is not null then jsonb_build_object(
    'at', s.closed_at, 'by', s.closed_by, 'counted', coalesce(s.counted, '[]'),
    'counted_cash', s.counted_cash, 'expected_cash', s.device_expected_cash,
    'difference', s.counted_cash - s.device_expected_cash, 'note', s.close_note,
    'recount_reason', s.close_recount_reason, 'opening_float', s.close_opening_float,
    'hand_ins_left', coalesce(s.close_hand_ins_left, '[]')) end
$$;

do $change$
declare
  doc text;
  src text;
begin
  src := pg_get_functiondef('app.pos_push_write_shift(uuid, jsonb)'::regprocedure);
  doc := replace(src, $a$close_opening_float, flags, received, recount, client_updated_at, change_seq)$a$,
                      $b$close_opening_float, close_hand_ins_left, flags, received, recount, client_updated_at, change_seq)$b$);
  if doc = src then raise exception 'pos_push_write_shift: the columns were not found'; end if;
  src := doc;
  -- an empty list is stored as null: nothing left
  doc := replace(src, $a$(d -> 'close' ->> 'opening_float')::bigint,$a$,
                      $b$(d -> 'close' ->> 'opening_float')::bigint,
         nullif(nullif(d -> 'close' -> 'hand_ins_left', 'null'), '[]'),$b$);
  if doc = src then raise exception 'pos_push_write_shift: the values were not found'; end if;
  src := doc;
  doc := replace(src, $a$close_opening_float = excluded.close_opening_float,$a$,
                      $b$close_opening_float = excluded.close_opening_float,
    close_hand_ins_left = excluded.close_hand_ins_left,$b$);
  if doc = src then raise exception 'pos_push_write_shift: the update was not found'; end if;
  execute doc;
end
$change$;

-- 2. The flag: as 20261218100000_pos_device_qr_fact_flag.sql, plus table_cash_cleared ------------

create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact',
    'table_cash_cleared']
$$;
