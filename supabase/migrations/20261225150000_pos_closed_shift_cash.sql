-- TM-1487 (proposed, recommended default "siguiente-turno"; contract v0.94.0): the cash a closed
-- shift left with a waiter (pos_shift.close_hand_ins_left) is received in a later open shift.
--
-- pos_cash_movement.from_shift_id (CashMovement.from_shift_id): the closed shift whose left cash a
-- receipt receives. Only with from_staff_id and never with covers_payment_ids, and never its own
-- shift. The receipt's cash is in its own shift's drawer as any cash-in; the closed shift's report
-- counts it as received after the close. No foreign key: a push never refuses a fact that already
-- happened, and an id that names no closed shift of the location counts for nothing there. A
-- shift id has no unit: nothing to tag. The table is append-only: a column, its check and an
-- index for the closed shift's report and the snapshot are all this does to it.
--
-- The document and writer functions are their latest definitions with small changes, made on
-- the text the database holds (`pg_get_functiondef`), as 20261225130000_pos_waiter_cash_leftovers.sql
-- did, so nothing else in them can drift; each raises if a patched text is not found.

alter table public.pos_cash_movement add column from_shift_id uuid;
alter table public.pos_cash_movement
  add constraint pos_cash_movement_from_shift_only_late_receipt
  check (from_shift_id is null
         or (from_staff_id is not null and covers_payment_ids is null and from_shift_id <> shift_id));

create index pos_cash_movement_from_shift_idx on public.pos_cash_movement (tenant_id, from_shift_id)
  where from_shift_id is not null;

do $change$
declare
  doc text;
  src text;
begin
  -- the closed shift in the cash movement's document
  src := pg_get_functiondef('app.pos_cash_movement_document(uuid, uuid)'::regprocedure);
  doc := replace(src, '''covers_payment_ids'', m.covers_payment_ids,',
                      '''covers_payment_ids'', m.covers_payment_ids, ''from_shift_id'', m.from_shift_id,');
  if doc = src then raise exception 'pos_cash_movement_document: the fields were not found'; end if;
  execute doc;

  -- and as a push stores it
  src := pg_get_functiondef('app.pos_push_write_cash_movement(uuid, jsonb)'::regprocedure);
  doc := replace(src, 'corrects_id, from_staff_id, covers_payment_ids, created_at_device,',
                      'corrects_id, from_staff_id, covers_payment_ids, from_shift_id, created_at_device,');
  if doc = src then raise exception 'pos_push_write_cash_movement: the columns were not found'; end if;
  src := doc;
  doc := replace(src, 'then array(select jsonb_array_elements_text(d -> ''covers_payment_ids'')::uuid) end,',
                      'then array(select jsonb_array_elements_text(d -> ''covers_payment_ids'')::uuid) end, '
                      || '(d ->> ''from_shift_id'')::uuid,');
  if doc = src then raise exception 'pos_push_write_cash_movement: the values were not found'; end if;
  execute doc;
end
$change$;
