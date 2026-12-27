-- TM-175 (proposed, recommended default "recontar-pin"; contract v0.149.0): the person who closed a
-- shift saw the expected cash and the difference, so their recount stands only when someone else
-- who may reopen allowed it with their PIN (tamal_contracts.pos.ShiftClose.authorized_by and
-- authorization_proof, checked by the push: tamal_pos_core.recount_pin, identity).
--
-- pos_shift.close_authorized_by and close_authorization_proof: the kept close's, part of the close
-- and so set once with it (the guard lets them change only with the close, as
-- 20261225120000_pos_close_hand_ins_left.sql's list). The kept close is the first count and
-- carries them only when a device sent a recount first (the tablet waits for its close to reach
-- the server, so a modified one); keeping them means the document reads back as it was sent.
-- `received` and `recount` are the closes as sent (jsonb), so they carry them with no change here.
-- The proof takes the one spelling the contract takes (20261214210000_pos_proof_one_spelling.sql).
-- Nothing ties the two columns together: a close is stored as the device sent it (a proof with no
-- manager means nothing and stands behind nothing), so a push is never refused over it.
--
-- pos_push_write_shift is its latest definition with the columns added, made on the text the
-- database holds (`pg_get_functiondef`), as 20261225120000_pos_close_hand_ins_left.sql did, so
-- nothing else in it can drift; it raises if a patched text is not found.

alter table public.pos_shift
  add column close_authorized_by uuid,
  add column close_authorization_proof text,
  add constraint pos_shift_close_authorization_proof_check check (
    close_authorization_proof ~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$');

-- A person and a proof have no unit: nothing to tag with app.tag (docs/tamal/02-data-model.md 3.4).
select app.add_text_checks('public.pos_shift');

-- As 20261225120000_pos_close_hand_ins_left.sql, plus the two columns in the close's list.
drop trigger guard_fact_update on public.pos_shift;
create trigger guard_fact_update before update on public.pos_shift
  for each row execute function app.guard_fact_update(
    'business_date,expected_cash,difference,flags,client_updated_at,change_seq,received,recount,'
      'resolved_at,resolved_by,resolved_opening_float,resolved_counted_cash,resolved_reason,resolved_reason_by',
    'closed_at:status,closed_at,closed_by,counted,counted_cash,device_expected_cash,close_note,close_recount_reason,'
      'close_opening_float,close_hand_ins_left,close_authorized_by,close_authorization_proof');

-- The close in the document: as 20261225120000_pos_close_hand_ins_left.sql, plus the approval.
create or replace function app.pos_shift_close_value(s public.pos_shift) returns jsonb
language sql immutable set search_path = ''
as $$
  select case when s.closed_at is not null then jsonb_build_object(
    'at', s.closed_at, 'by', s.closed_by, 'counted', coalesce(s.counted, '[]'),
    'counted_cash', s.counted_cash, 'expected_cash', s.device_expected_cash,
    'difference', s.counted_cash - s.device_expected_cash, 'note', s.close_note,
    'recount_reason', s.close_recount_reason, 'opening_float', s.close_opening_float,
    'hand_ins_left', coalesce(s.close_hand_ins_left, '[]'),
    'authorized_by', s.close_authorized_by,
    'authorization_proof', s.close_authorization_proof) end
$$;

do $change$
declare
  doc text;
  src text;
begin
  src := pg_get_functiondef('app.pos_push_write_shift(uuid, jsonb)'::regprocedure);
  doc := replace(src, $a$close_hand_ins_left, flags, received, recount, client_updated_at, change_seq)$a$,
                      $b$close_hand_ins_left, close_authorized_by, close_authorization_proof, flags, received, recount, client_updated_at, change_seq)$b$);
  if doc = src then raise exception 'pos_push_write_shift: the columns were not found'; end if;
  src := doc;
  doc := replace(src, $a$nullif(nullif(d -> 'close' -> 'hand_ins_left', 'null'), '[]'),$a$,
                      $b$nullif(nullif(d -> 'close' -> 'hand_ins_left', 'null'), '[]'),
         (d -> 'close' ->> 'authorized_by')::uuid, d -> 'close' ->> 'authorization_proof',$b$);
  if doc = src then raise exception 'pos_push_write_shift: the values were not found'; end if;
  src := doc;
  doc := replace(src, $a$close_hand_ins_left = excluded.close_hand_ins_left,$a$,
                      $b$close_hand_ins_left = excluded.close_hand_ins_left,
    close_authorized_by = excluded.close_authorized_by,
    close_authorization_proof = excluded.close_authorization_proof,$b$);
  if doc = src then raise exception 'pos_push_write_shift: the update was not found'; end if;
  execute doc;
end
$change$;
