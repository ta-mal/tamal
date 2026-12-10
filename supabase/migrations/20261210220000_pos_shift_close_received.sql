-- #383 cases 2 and 3 (contract v0.17, docs/tamal/03-api-contract.md section 5.5 rule 8): a shift
-- report lists the sales that moved after the shift's count (`ShiftReport.moved_sales`). Whether a
-- sale moved is worked out from when the server first stored each fact, on one clock, the
-- database's: pos_payment.created_at, pos_order_event.created_at and pos_shift.created_at (each
-- `now()` of the push that first wrote the row; a payment is never rewritten, an event is only
-- added, a shift's row only updated), and this column for the close.
--
-- pos_shift.close_received_at: `now()` of the write that first stored the shift's close (an insert
-- of a closed shift, or the update that set closed_at). Set only by the trigger below; an earlier
-- close that replaces the kept one later (guard_fact_update allows it) keeps it. A direct write of
-- it is refused by guard_fact_update, which runs first (triggers fire by name) and does not list
-- it. Facts stored by the same push compare equal, so they count as known at the count.
--
-- Existing closed shifts get the earliest close in `received` (the API's clock when it arrived),
-- else updated_at: an estimate on another clock, for rows stored before this migration.

alter table public.pos_shift add column close_received_at timestamptz;

create function app.pos_shift_stamp_close() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.close_received_at := case when new.closed_at is not null then now() end;
  elsif old.close_received_at is not null then
    new.close_received_at := old.close_received_at;
  elsif new.closed_at is not null then
    new.close_received_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.pos_shift_stamp_close() from public;

-- after guard_fact_update (g), before took_part and touch_sync, which takes the sync number last
create trigger stamp_close before insert or update on public.pos_shift
  for each row execute function app.pos_shift_stamp_close();

-- The fill: user triggers off, so no guard refuses it and no shift takes a new sync number (its
-- document does not change).
alter table public.pos_shift disable trigger user;
update public.pos_shift s set close_received_at = coalesce(
  (select min((r ->> 'received_at')::timestamptz) from jsonb_array_elements(s.received) r
   where jsonb_typeof(r -> 'close') = 'object'),
  s.updated_at)
where s.closed_at is not null;
alter table public.pos_shift enable trigger user;

alter table public.pos_shift
  add constraint pos_shift_close_received check ((closed_at is null) = (close_received_at is null));
