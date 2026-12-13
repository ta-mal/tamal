-- TM-293 round 2 (contract v0.8, docs/tamal/03-api-contract.md section 5.1 rule 6 and 5.9): a cash
-- shift keeps each device's first and latest opening and close, a person clears its sync_conflict by picking the
-- float and count that stand, and a recount is a later close with a reason.
--
-- 1. pos_shift.received: the openings and closes the server received for the shift, each with the
--    device whose push brought it and the server's clock (tamal_contracts.pos.ShiftReceived). The
--    merge (tamal_pos_core.merge.merge_shift) adds only values it never saw, and keeps from each
--    device its first and its latest of each kind (SHIFT_RECEIVED_PER_DEVICE = 2), so one tablet
--    cannot push out another's value. app.pos_push_write_shift refuses a `received` with fewer
--    values, more than two of a kind from one device, or without a device's first value.
-- 2. pos_shift.close_recount_reason: ShiftClose.recount_reason of the kept close (set once, with it).
-- 3. pos_shift.resolved_*: how a person cleared the shift (ShiftResolution). Written only by
--    app.pos_shift_clear_conflict; the push never writes them.
-- 4. app.pos_shift_clear_conflict: the same person and location check as app.pos_sales_clear_hold
--    (app.pos_sales_approver, refusals audited), the location's sync lock, the change_seq the person
--    saw, and an audit row with both sides. The shift writes no sales fact and does not touch the
--    cut-over date, so it takes only the sync counter and nothing before it: the lock order of
--    20261209090000_pos_sales_cutover_lock.sql (slice, cut-over, counters) holds.
-- Existing shifts get their opening (pushed by the shift's own device, which a push stamps on a new
-- shift) and their close (device unknown: null) in `received`.

-- 1-3. The columns ------------------------------------------------------------------------------------

alter table public.pos_shift
  add column received jsonb not null default '[]'
    check (jsonb_typeof(received) = 'array'),
  add column close_recount_reason text check (char_length(close_recount_reason) between 1 and 500),
  add column resolved_at timestamptz,
  add column resolved_by uuid,
  add column resolved_opening_float bigint check (resolved_opening_float >= 0),
  add column resolved_counted_cash bigint check (resolved_counted_cash >= 0),
  add column resolved_reason text check (char_length(resolved_reason) between 1 and 500),
  add constraint pos_shift_recount_closed check (status = 'closed' or close_recount_reason is null),
  add constraint pos_shift_resolution_complete check (
    num_nonnulls(resolved_at, resolved_by, resolved_opening_float) in (0, 3)
    and (resolved_at is not null or num_nonnulls(resolved_counted_cash, resolved_reason) = 0));
-- Not blank, as the contract's Note: the table's text checks again, the two new columns included.
select app.add_text_checks('public.pos_shift');
select app.tag('public.pos_shift', 'unit=centavos', array['resolved_opening_float', 'resolved_counted_cash']);
select app.tag('public.pos_shift', 'shape=list of tamal_contracts.pos.ShiftReceived', array['received']);

-- The push may grow `received` and set the recount reason with the close; the clearance writes the
-- resolution. Everything else stays as 20261202100000_pos_tables.sql fixed it.
drop trigger guard_fact_update on public.pos_shift;
create trigger guard_fact_update before update on public.pos_shift
  for each row execute function app.guard_fact_update(
    'business_date,expected_cash,difference,flags,client_updated_at,change_seq,received,'
      'resolved_at,resolved_by,resolved_opening_float,resolved_counted_cash,resolved_reason',
    'closed_at:status,closed_at,closed_by,counted,counted_cash,device_expected_cash,close_note,close_recount_reason');

-- The kept close as a ShiftClose (null for an open shift).
create function app.pos_shift_close_value(s public.pos_shift) returns jsonb
language sql immutable set search_path = ''
as $$
  select case when s.closed_at is not null then jsonb_build_object(
    'at', s.closed_at, 'by', s.closed_by, 'counted', coalesce(s.counted, '[]'),
    'counted_cash', s.counted_cash, 'expected_cash', s.device_expected_cash,
    'difference', s.counted_cash - s.device_expected_cash, 'note', s.close_note,
    'recount_reason', s.close_recount_reason) end
$$;

update public.pos_shift s set received =
  jsonb_build_array(jsonb_build_object(
    'device_id', s.device_id, 'received_at', s.created_at, 'close', null,
    'opening', jsonb_build_object('device_id', s.device_id, 'opened_at', s.opened_at,
                                  'opened_by', s.opened_by, 'opening_float', s.opening_float)))
  || case when s.closed_at is null then '[]'::jsonb
          else jsonb_build_array(jsonb_build_object(
            'device_id', null, 'received_at', s.updated_at, 'opening', null,
            'close', app.pos_shift_close_value(s))) end
where s.received = '[]';

-- The document: as 20261205090000_pos_push_apply.sql, plus `received`, `resolution` and the
-- close's `recount_reason`.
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
    'resolution', case when s.resolved_at is not null then jsonb_build_object(
      'at', s.resolved_at, 'by', s.resolved_by, 'opening_float', s.resolved_opening_float,
      'counted_cash', s.resolved_counted_cash, 'reason', s.resolved_reason) end)
  from public.pos_shift s
  where s.tenant_id = p_tenant_id and s.id = p_shift_id
$$;

-- The write: as 20261205090000_pos_push_apply.sql, plus `received` (only ever grows) and the
-- close's recount reason. It never writes the resolution.
create or replace function app.pos_push_write_shift(p_device_id uuid, p_doc jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  sid constant uuid := (p_doc ->> 'id')::uuid;
  had jsonb;
  before jsonb;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  perform app.pos_push_refuse_elsewhere(loc, p_doc);
  if exists (select 1 from public.pos_shift s
             where s.id = sid and (s.tenant_id, s.location_id) is distinct from (t, loc)) then
    raise exception 'pos push: shift % already belongs to another location', sid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  select s.received into had from public.pos_shift s where s.tenant_id = t and s.id = sid;
  -- By count, not by text: the merge writes back what it read, but an instant can come back in
  -- another spelling of the same moment (a backfilled `+00:00` as `Z`).
  if had is not null and jsonb_array_length(coalesce(p_doc -> 'received', '[]')) < jsonb_array_length(had) then
    raise exception 'pos_shift.received only grows: a value the server received is never dropped'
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
    flags, received, client_updated_at, change_seq)
  select sid, t, loc, p_device_id, (d ->> 'business_date')::date,
         (d ->> 'opened_at')::timestamptz, (d ->> 'opened_by')::uuid, (d ->> 'opening_float')::bigint,
         (d ->> 'status')::app.shift_status, (d -> 'close' ->> 'at')::timestamptz,
         (d -> 'close' ->> 'by')::uuid, nullif(d -> 'close' -> 'counted', 'null'),
         (d -> 'close' ->> 'counted_cash')::bigint, (d -> 'close' ->> 'expected_cash')::bigint,
         d -> 'close' ->> 'note', d -> 'close' ->> 'recount_reason',
         array(select jsonb_array_elements_text(d -> 'flags')),
         coalesce(d -> 'received', '[]'), (d ->> 'updated_at')::timestamptz, 0
  from (select p_doc as d) doc
  on conflict (id) do update set
    status = excluded.status, closed_at = excluded.closed_at, closed_by = excluded.closed_by,
    counted = excluded.counted, counted_cash = excluded.counted_cash,
    device_expected_cash = excluded.device_expected_cash, close_note = excluded.close_note,
    close_recount_reason = excluded.close_recount_reason, flags = excluded.flags,
    received = excluded.received, client_updated_at = excluded.client_updated_at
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

-- 4. The clearance --------------------------------------------------------------------------------
-- A person decides which float and count of a held shift stand (p_counted_cash null for an open
-- shift), as they saw it (p_change_seq). Answers {code, ...}:
-- - `cleared` {location_id, change_seq}: the resolution is stored, `sync_conflict` removed, audited;
-- - `not_found`: no such shift, or the person is no member of the tenant;
-- - `forbidden` {reason}: not an owner, admin or manager of the shift's location (audited);
-- - `changed` {change_seq}: the shift moved since the person saw it: nothing written;
-- - `not_held`: no `sync_conflict` to clear;
-- - `invalid`: a count for an open shift, none for a closed one, a negative amount, a reason over
--   500 characters;
-- - `reason_needed`: an amount no device sent (none of `received`, nor the kept one) without a reason.
-- Who may within those roles (ERMO's open rule, `ownerdate` / `managersall`) is the route's
-- (mermia_api.pos.sales_rules in #349), as for app.pos_sales_clear_hold.
create function app.pos_shift_clear_conflict(
  p_tenant_id uuid, p_shift_id uuid, p_change_seq bigint, p_user_id uuid,
  p_opening_float bigint, p_counted_cash bigint, p_reason text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  loc uuid;
  why text;
  s public.pos_shift;
  reason constant text := nullif(btrim(p_reason), '');
  sent boolean;
  seq bigint;
begin
  select x.location_id into loc from public.pos_shift x where x.tenant_id = p_tenant_id and x.id = p_shift_id;
  if not found then
    return jsonb_build_object('code', 'not_found');
  end if;
  why := app.pos_sales_approver(p_tenant_id, loc, p_user_id);
  if why = 'not_member' then
    return jsonb_build_object('code', 'not_found');
  elsif why is not null then
    insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, after)
    values (p_tenant_id, p_user_id, 'user', 'web', 'pos_shift.conflict_refused', 'pos_shift', p_shift_id,
            jsonb_build_object('reason', why));
    return jsonb_build_object('code', 'forbidden', 'reason', why);
  end if;
  perform app.lock_sync(p_tenant_id, loc);
  select * into s from public.pos_shift x where x.tenant_id = p_tenant_id and x.id = p_shift_id;
  if s.change_seq is distinct from p_change_seq then
    return jsonb_build_object('code', 'changed', 'change_seq', s.change_seq);
  elsif not ('sync_conflict' = any (s.flags)) then
    return jsonb_build_object('code', 'not_held');
  elsif p_opening_float is null or p_opening_float < 0 or p_counted_cash < 0
        or (s.status = 'open') <> (p_counted_cash is null) or char_length(reason) > 500 then
    return jsonb_build_object('code', 'invalid');
  end if;
  sent := (p_opening_float = s.opening_float
           or exists (select 1 from jsonb_array_elements(s.received) r
                      where (r -> 'opening' ->> 'opening_float')::bigint = p_opening_float))
      and (p_counted_cash is null or p_counted_cash = s.counted_cash
           or exists (select 1 from jsonb_array_elements(s.received) r
                      where (r -> 'close' ->> 'counted_cash')::bigint = p_counted_cash));
  if not sent and reason is null then
    return jsonb_build_object('code', 'reason_needed');
  end if;
  update public.pos_shift x set
    flags = array_remove(x.flags, 'sync_conflict'), resolved_at = now(), resolved_by = p_user_id,
    resolved_opening_float = p_opening_float, resolved_counted_cash = p_counted_cash,
    resolved_reason = reason
  where x.tenant_id = p_tenant_id and x.id = p_shift_id
  returning x.change_seq into seq;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_shift.conflict_cleared', 'pos_shift', p_shift_id,
          jsonb_build_object('change_seq', s.change_seq, 'flags', to_jsonb(s.flags),
                             'opening_float', s.opening_float, 'counted_cash', s.counted_cash,
                             'received', s.received,
                             'resolved_opening_float', s.resolved_opening_float,
                             'resolved_counted_cash', s.resolved_counted_cash),
          jsonb_build_object('change_seq', seq, 'opening_float', p_opening_float,
                             'counted_cash', p_counted_cash, 'reason', reason, 'sent_by_a_device', sent));
  return jsonb_build_object('code', 'cleared', 'location_id', loc, 'change_seq', seq);
end
$$;

revoke all on function app.pos_shift_close_value(public.pos_shift),
  app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text)
  from public;
-- pos_shift_close_value: app.pos_shift_document is SECURITY INVOKER and the backend calls it.
grant execute on function app.pos_shift_close_value(public.pos_shift),
  app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text)
  to service_role;
