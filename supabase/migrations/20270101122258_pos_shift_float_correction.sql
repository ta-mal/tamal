-- TM-2258 (ERMO, 2027-01-01, "fondo-corregir"): a person fixes a mistyped opening float on Caja.
--
-- pos_shift.float_corrections (tamal_contracts.pos.Shift.float_corrections, FloatCorrection): each
-- correction as the push judged it (tamal_pos_core.float_fix: its flags are the server's, set when it
-- first stored it). Added by id and never rewritten: the write refuses a document that drops a
-- correction the row holds, or changes one, as it refuses one that drops a value of `received`
-- (42501 pos_document_refused). The reason is left out of that comparison: #912 masks card numbers
-- in it, and a later mask may cover more of a held one. At most 20 (FLOAT_CORRECTIONS_MAX); an empty
-- list is a shift never corrected, or one from before TM-2258. The shift's own opening_float never
-- changes (the guard does not list it, as before); the float that stands is worked out from the
-- document (tamal_pos_core.standing_float), so no column holds it.
--
-- The flag float_corrected (tamal_contracts.pos.SyncFlag): on a shift with a correction that stands.
-- Worked out by the push from the document; it holds nothing.
--
-- pos_push_write_shift is its latest definition with the column added, made on the text the database
-- holds (`pg_get_functiondef`), as 20261227100000_pos_recount_approval.sql did, so nothing else in it
-- can drift; it raises if a patched text is not found.

-- 1. The column ---------------------------------------------------------------------------------

alter table public.pos_shift
  add column float_corrections jsonb not null default '[]',
  add constraint pos_shift_float_corrections check (
    jsonb_typeof(float_corrections) = 'array' and jsonb_array_length(float_corrections) <= 20);
select app.tag('public.pos_shift', 'shape=list of tamal_contracts.pos.FloatCorrection',
               array['float_corrections']);

-- As 20261227100000_pos_recount_approval.sql, plus the column in the first list: the push adds to it
-- (the write refuses a drop or a change, below).
drop trigger guard_fact_update on public.pos_shift;
create trigger guard_fact_update before update on public.pos_shift
  for each row execute function app.guard_fact_update(
    'business_date,expected_cash,difference,flags,client_updated_at,change_seq,received,recount,'
      'resolved_at,resolved_by,resolved_opening_float,resolved_counted_cash,resolved_reason,resolved_reason_by,'
      'float_corrections',
    'closed_at:status,closed_at,closed_by,counted,counted_cash,device_expected_cash,close_note,close_recount_reason,'
      'close_opening_float,close_hand_ins_left,close_authorized_by,close_authorization_proof');

-- 2. The write ----------------------------------------------------------------------------------

do $change$
declare
  doc text;
  src text;
begin
  src := pg_get_functiondef('app.pos_push_write_shift(uuid, jsonb)'::regprocedure);
  doc := replace(src, $a$  had_recount jsonb;$a$,
                      $b$  had_recount jsonb;
  had_fixes jsonb;$b$);
  if doc = src then raise exception 'pos_push_write_shift: the declarations were not found'; end if;
  src := doc;
  doc := replace(src, $a$select s.received, s.recount into had, had_recount from public.pos_shift s where s.tenant_id = t and s.id = sid;$a$,
                      $b$select s.received, s.recount, s.float_corrections into had, had_recount, had_fixes
    from public.pos_shift s where s.tenant_id = t and s.id = sid;
  -- TM-2258: a correction of the float the server holds stays as stored (compared by id; an instant
  -- by the moment, for the spelling; the reason apart, which #912 may mask more of later).
  if exists (select 1 from jsonb_array_elements(coalesce(had_fixes, '[]')) h
             where not exists (
               select 1 from jsonb_array_elements(coalesce(nullif(p_doc -> 'float_corrections', 'null'), '[]')) n
               where n ->> 'id' = h ->> 'id'
                 and n - 'at' - 'reason' = h - 'at' - 'reason'
                 and (n ->> 'at')::timestamptz = (h ->> 'at')::timestamptz)) then
    raise exception 'pos_shift.float_corrections only grows: a correction the server holds is kept as stored'
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;$b$);
  if doc = src then raise exception 'pos_push_write_shift: the read of the row was not found'; end if;
  src := doc;
  doc := replace(src, $a$flags, received, recount, client_updated_at, change_seq)$a$,
                      $b$flags, received, recount, float_corrections, client_updated_at, change_seq)$b$);
  if doc = src then raise exception 'pos_push_write_shift: the columns were not found'; end if;
  src := doc;
  doc := replace(src, $a$coalesce(d -> 'received', '[]'), nullif(d -> 'recount', 'null'),$a$,
                      $b$coalesce(d -> 'received', '[]'), nullif(d -> 'recount', 'null'),
         coalesce(nullif(d -> 'float_corrections', 'null'), '[]'),$b$);
  if doc = src then raise exception 'pos_push_write_shift: the values were not found'; end if;
  src := doc;
  doc := replace(src, $a$recount = excluded.recount,$a$,
                      $b$recount = excluded.recount, float_corrections = excluded.float_corrections,$b$);
  if doc = src then raise exception 'pos_push_write_shift: the update was not found'; end if;
  execute doc;
end
$change$;

-- 3. The document: as 20261210140000_pos_shift_reason_by.sql (the close is pos_shift_close_value's,
-- last made by 20261227100000_pos_recount_approval.sql), plus `float_corrections` -------------------

create or replace function app.pos_shift_document(p_tenant_id uuid, p_shift_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', s.id, 'location_id', s.location_id, 'device_id', s.device_id, 'business_date', s.business_date,
    'opened_at', s.opened_at, 'opened_by', s.opened_by, 'opening_float', s.opening_float, 'status', s.status,
    'close', app.pos_shift_close_value(s),
    'updated_at', s.client_updated_at,
    'flags', to_jsonb(s.flags),
    'received', s.received,
    'recount', s.recount,
    'resolution', case when s.resolved_at is not null then jsonb_build_object(
      'at', s.resolved_at, 'by', s.resolved_by, 'opening_float', s.resolved_opening_float,
      'counted_cash', s.resolved_counted_cash, 'reason', s.resolved_reason,
      'reason_by', s.resolved_reason_by) end,
    'float_corrections', s.float_corrections)
  from public.pos_shift s
  where s.tenant_id = p_tenant_id and s.id = p_shift_id
$$;

-- 4. The flag: as 20261230192170_pos_held_on_closed_bill.sql, plus float_corrected at the end ------

create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact',
    'table_cash_cleared', 'duplicate_hand_in', 'tip_not_theirs', 'tip_amount_mismatch',
    'tip_paid_self', 'hand_over_unverified', 'sold_out_sent', 'held_on_closed_bill',
    'float_corrected']
$$;
