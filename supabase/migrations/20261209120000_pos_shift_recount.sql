-- TM-362 / TM-363 (contract v0.8.1, docs/tamal/03-api-contract.md section 5.1 rule 6 and 5.9): the standing
-- recount of a cash shift is kept apart from each device's first and latest values.
--
-- 1. pos_shift.recount (tamal_contracts.pos.Shift.recount, a ShiftReceived): the last recount that stood
--    without a hold, in the order the server applied them (pushes of a location wait for its sync lock).
--    pos_shift.received keeps from each device its first and latest close, so a shared tablet's next value
--    could push the standing recount out of it (#362); here it stays. A recount by another person than
--    the one who made the standing recount no longer stands: it holds the shift (#363, ERMO's hold-clean
--    rule of 2026-12-07); that is the merge's (tamal_pos_core.shift_values.stands_as_recount).
--    app.pos_push_write_shift refuses a write that drops a stored recount.
-- 2. app.pos_shift_clear_conflict: the standing recount's count is one a device sent, so a person picks it
--    with no reason, as any value in `received`.
-- Existing shifts: the recount that stood under v0.8 (the latest recount the server received after the
-- kept close, of a shift neither held nor resolved with a count) becomes `recount`, so no count that
-- stands changes. A held shift's earlier standing recount was not recorded; it stays null.

-- 1. The column ----------------------------------------------------------------------------------------

alter table public.pos_shift
  add column recount jsonb,
  add constraint pos_shift_recount_shape check (
    recount is null
    or (status = 'closed' and jsonb_typeof(recount) = 'object'
        and jsonb_typeof(recount -> 'close') = 'object'
        and (recount -> 'close' ->> 'recount_reason') is not null));
select app.tag('public.pos_shift', 'shape=tamal_contracts.pos.ShiftReceived', array['recount']);

-- The push may set `recount`; everything else as 20261209110000_pos_shift_conflict.sql fixed it.
drop trigger guard_fact_update on public.pos_shift;
create trigger guard_fact_update before update on public.pos_shift
  for each row execute function app.guard_fact_update(
    'business_date,expected_cash,difference,flags,client_updated_at,change_seq,received,recount,'
      'resolved_at,resolved_by,resolved_opening_float,resolved_counted_cash,resolved_reason',
    'closed_at:status,closed_at,closed_by,counted,counted_cash,device_expected_cash,close_note,close_recount_reason');

-- The recount that stood under v0.8 (tamal_pos_core.shifts.standing_count then): the latest by the
-- server's clock, of a shift neither held nor resolved with a count.
update public.pos_shift s set recount = (
  select r from jsonb_array_elements(s.received) r
  where jsonb_typeof(r -> 'close') = 'object'
    and (r -> 'close' ->> 'recount_reason') is not null
    and (r -> 'close' ->> 'at')::timestamptz > s.closed_at
  order by (r ->> 'received_at')::timestamptz desc, (r -> 'close' ->> 'at')::timestamptz desc, r::text desc
  limit 1)
where s.status = 'closed' and not ('sync_conflict' = any (s.flags)) and s.resolved_counted_cash is null
  and exists (select 1 from jsonb_array_elements(s.received) r
              where (r -> 'close' ->> 'recount_reason') is not null
                and (r -> 'close' ->> 'at')::timestamptz > s.closed_at);

-- The document: as 20261209110000_pos_shift_conflict.sql, plus `recount`.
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
      'counted_cash', s.resolved_counted_cash, 'reason', s.resolved_reason) end)
  from public.pos_shift s
  where s.tenant_id = p_tenant_id and s.id = p_shift_id
$$;

-- The write: as 20261209110000_pos_shift_conflict.sql, plus `recount`, which a write never drops.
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
    flags, received, recount, client_updated_at, change_seq)
  select sid, t, loc, p_device_id, (d ->> 'business_date')::date,
         (d ->> 'opened_at')::timestamptz, (d ->> 'opened_by')::uuid, (d ->> 'opening_float')::bigint,
         (d ->> 'status')::app.shift_status, (d -> 'close' ->> 'at')::timestamptz,
         (d -> 'close' ->> 'by')::uuid, nullif(d -> 'close' -> 'counted', 'null'),
         (d -> 'close' ->> 'counted_cash')::bigint, (d -> 'close' ->> 'expected_cash')::bigint,
         d -> 'close' ->> 'note', d -> 'close' ->> 'recount_reason',
         array(select jsonb_array_elements_text(d -> 'flags')),
         coalesce(d -> 'received', '[]'), nullif(d -> 'recount', 'null'),
         (d ->> 'updated_at')::timestamptz, 0
  from (select p_doc as d) doc
  on conflict (id) do update set
    status = excluded.status, closed_at = excluded.closed_at, closed_by = excluded.closed_by,
    counted = excluded.counted, counted_cash = excluded.counted_cash,
    device_expected_cash = excluded.device_expected_cash, close_note = excluded.close_note,
    close_recount_reason = excluded.close_recount_reason, flags = excluded.flags,
    received = excluded.received, recount = excluded.recount,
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

-- 2. The clearance: as 20261209110000_pos_shift_conflict.sql; the standing recount's count was sent by a
-- device, and the audit row's `before` carries it.
create or replace function app.pos_shift_clear_conflict(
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
  -- every comparison can be NULL (no standing recount, no stored count), and NULL would skip the reason
  sent := coalesce(
    (coalesce(p_opening_float = s.opening_float, false)
     or exists (select 1 from jsonb_array_elements(s.received) r
                where (r -> 'opening' ->> 'opening_float')::bigint = p_opening_float))
    and (p_counted_cash is null
         or coalesce(p_counted_cash = s.counted_cash, false)
         or coalesce(p_counted_cash = (s.recount -> 'close' ->> 'counted_cash')::bigint, false)
         or exists (select 1 from jsonb_array_elements(s.received) r
                    where (r -> 'close' ->> 'counted_cash')::bigint = p_counted_cash)),
    false);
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
                             'received', s.received, 'recount', s.recount,
                             'resolved_opening_float', s.resolved_opening_float,
                             'resolved_counted_cash', s.resolved_counted_cash),
          jsonb_build_object('change_seq', seq, 'opening_float', p_opening_float,
                             'counted_cash', p_counted_cash, 'reason', reason, 'sent_by_a_device', sent));
  return jsonb_build_object('code', 'cleared', 'location_id', loc, 'change_seq', seq);
end
$$;

-- Who may run what: as before (20261205090000_pos_push_apply.sql, 20261209110000_pos_shift_conflict.sql).
revoke all on function
  app.pos_shift_document(uuid, uuid), app.pos_push_write_shift(uuid, jsonb),
  app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text)
  from public;
grant execute on function
  app.pos_shift_document(uuid, uuid), app.pos_push_write_shift(uuid, jsonb),
  app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text)
  to service_role;
