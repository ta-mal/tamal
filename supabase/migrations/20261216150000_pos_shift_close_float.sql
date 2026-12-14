-- TM-718 (contract v0.43, docs/tamal/03-api-contract.md section 5.1 rule 6 and section 5.5): a close says the
-- opening float its expected cash was summed from.
--
-- pos_shift.close_opening_float (tamal_contracts.pos.ShiftClose.opening_float): the float that stood on the
-- device when it closed (a clearance it had pulled, else the shift's), the one its device_expected_cash was
-- summed from. A float a person clears after the close moves the cash the shift was counted against by the float
-- that stands minus this one; without it a tablet cannot tell a clearance it summed from one it did not. Part of
-- the close, so set once with it: the guard lets it change only with the close (an earlier close replaces the
-- kept one, contract 5.1 rule 6). Null: an open shift, or a close from before v0.43 (stored shifts keep null).
-- `received` and `recount` are the closes as sent (jsonb), so they carry it with no change here.

-- 1. The column ----------------------------------------------------------------------------------------

alter table public.pos_shift
  add column close_opening_float bigint,
  add constraint pos_shift_close_opening_float check (
    close_opening_float is null or (status = 'closed' and close_opening_float >= 0));
select app.tag('public.pos_shift', 'unit=centavos', array['close_opening_float']);

-- The push sets it only with the close: 20261210140000_pos_shift_reason_by.sql's lists, the column in the close's.
drop trigger guard_fact_update on public.pos_shift;
create trigger guard_fact_update before update on public.pos_shift
  for each row execute function app.guard_fact_update(
    'business_date,expected_cash,difference,flags,client_updated_at,change_seq,received,recount,'
      'resolved_at,resolved_by,resolved_opening_float,resolved_counted_cash,resolved_reason,resolved_reason_by',
    'closed_at:status,closed_at,closed_by,counted,counted_cash,device_expected_cash,close_note,close_recount_reason,'
      'close_opening_float');

-- 2. The close in the document: as 20261209110000_pos_shift_conflict.sql, plus `opening_float` -------------

create or replace function app.pos_shift_close_value(s public.pos_shift) returns jsonb
language sql immutable set search_path = ''
as $$
  select case when s.closed_at is not null then jsonb_build_object(
    'at', s.closed_at, 'by', s.closed_by, 'counted', coalesce(s.counted, '[]'),
    'counted_cash', s.counted_cash, 'expected_cash', s.device_expected_cash,
    'difference', s.counted_cash - s.device_expected_cash, 'note', s.close_note,
    'recount_reason', s.close_recount_reason, 'opening_float', s.close_opening_float) end
$$;

-- 3. The write: as 20261209120000_pos_shift_recount.sql, plus the close's `opening_float` ------------------

create or replace function app.pos_push_write_shift(p_device_id uuid, p_doc jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  sid constant uuid := (p_doc ->> 'id')::uuid;
  had jsonb;
  had_recount jsonb;
  before jsonb;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  perform app.pos_push_refuse_elsewhere(loc, p_doc);
  if exists (select 1 from public.pos_shift s
             where s.id = sid and (s.tenant_id, s.location_id) is distinct from (t, loc)) then
    raise exception 'pos push: shift % already belongs to another location', sid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  select s.received, s.recount into had, had_recount from public.pos_shift s where s.tenant_id = t and s.id = sid;
  -- By count, not by text: the merge writes back what it read, but an instant can come back in
  -- another spelling of the same moment (a backfilled `+00:00` as `Z`).
  if had is not null and jsonb_array_length(coalesce(p_doc -> 'received', '[]')) < jsonb_array_length(had) then
    raise exception 'pos_shift.received only grows: a value the server received is never dropped'
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  -- A later recount replaces the standing one; none takes it away (#362).
  if had_recount is not null and jsonb_typeof(p_doc -> 'recount') is distinct from 'object' then
    raise exception 'pos_shift.recount stays: a standing recount is replaced, never dropped'
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  -- From one device, at most its first and its latest opening, and the same of closes; and the
  -- first of each device stays (compared by device, kind and instant received, for the spelling).
  if exists (select 1 from jsonb_array_elements(coalesce(p_doc -> 'received', '[]')) r
             group by r ->> 'device_id', jsonb_typeof(r -> 'opening') = 'object'
             having count(*) > 2)
     or exists (select 1 from (
                  select distinct on (r ->> 'device_id', jsonb_typeof(r -> 'opening') = 'object')
                         r ->> 'device_id' as device, jsonb_typeof(r -> 'opening') = 'object' as opening,
                         (r ->> 'received_at')::timestamptz as received_at
                  from jsonb_array_elements(coalesce(had, '[]')) r
                  order by r ->> 'device_id', jsonb_typeof(r -> 'opening') = 'object',
                           (r ->> 'received_at')::timestamptz) first_of
                where not exists (select 1 from jsonb_array_elements(coalesce(p_doc -> 'received', '[]')) n
                                  where n ->> 'device_id' is not distinct from first_of.device
                                    and (jsonb_typeof(n -> 'opening') = 'object') = first_of.opening
                                    and (n ->> 'received_at')::timestamptz = first_of.received_at)) then
    raise exception 'pos_shift.received keeps a device''s first value and at most its latest besides'
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  before := app.pos_shift_document(t, sid);
  insert into public.pos_shift as s (
    id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, status,
    closed_at, closed_by, counted, counted_cash, device_expected_cash, close_note, close_recount_reason,
    close_opening_float, flags, received, recount, client_updated_at, change_seq)
  select sid, t, loc, p_device_id, (d ->> 'business_date')::date,
         (d ->> 'opened_at')::timestamptz, (d ->> 'opened_by')::uuid, (d ->> 'opening_float')::bigint,
         (d ->> 'status')::app.shift_status, (d -> 'close' ->> 'at')::timestamptz,
         (d -> 'close' ->> 'by')::uuid, nullif(d -> 'close' -> 'counted', 'null'),
         (d -> 'close' ->> 'counted_cash')::bigint, (d -> 'close' ->> 'expected_cash')::bigint,
         d -> 'close' ->> 'note', d -> 'close' ->> 'recount_reason',
         (d -> 'close' ->> 'opening_float')::bigint,
         array(select jsonb_array_elements_text(d -> 'flags')),
         coalesce(d -> 'received', '[]'), nullif(d -> 'recount', 'null'),
         (d ->> 'updated_at')::timestamptz, 0
  from (select p_doc as d) doc
  on conflict (id) do update set
    status = excluded.status, closed_at = excluded.closed_at, closed_by = excluded.closed_by,
    counted = excluded.counted, counted_cash = excluded.counted_cash,
    device_expected_cash = excluded.device_expected_cash, close_note = excluded.close_note,
    close_recount_reason = excluded.close_recount_reason, close_opening_float = excluded.close_opening_float,
    flags = excluded.flags, received = excluded.received, recount = excluded.recount,
    client_updated_at = excluded.client_updated_at
  where s.tenant_id = t and s.location_id = loc;
  if not found then  -- the row is another location's: stored meanwhile by another lock's push
    raise exception 'pos push: shift % already belongs to another location', sid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  -- TODO: the server's expected_cash and difference of the shift (contract 5.1 rule 6, the shift
  -- report) are not computed here; the shift report endpoint works them out from the documents.
  perform app.pos_push_audit(t, p_device_id, 'pos_shift', sid, before, app.pos_shift_document(t, sid));
end
$$;
