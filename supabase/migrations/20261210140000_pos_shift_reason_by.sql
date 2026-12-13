-- TM-417 (contract v0.13, docs/tamal/03-api-contract.md section 5.9): a held shift's kept reason names who wrote it.
--
-- Since 20261210100000_pos_shift_clear_repick.sql a person who keeps what stands on a held cash shift needs no
-- new reason, and the earlier resolved_reason is kept. resolved_by is then the latest person, not the reason's
-- author, and after two re-picks in a row even the audit row's `before.resolved_by` is a person who only kept it.
-- 1. pos_shift.resolved_reason_by: set when a reason is typed (the person who typed it), carried forward with
--    the reason when it is kept; null exactly when resolved_reason is null. The shift document's `resolution`
--    carries it as `reason_by` (tamal_contracts.pos.ShiftResolution.reason_by).
-- 2. app.pos_shift_clear_conflict: stores it, and the audit row says it: `before.resolved_reason_by`,
--    `after.reason_by`, and `after.stands_without_reason`: a value only the earlier resolution has (a device's
--    pick that was pushed out of `received` since) stands with no reason on record, so the record says so
--    instead of leaving the reason empty without a word.
-- Existing shifts: the author is the actor of the latest clearance that typed the reason (audit row of
-- `pos_shift.conflict_cleared` with a reason and not `reason_kept`), else `resolved_by`.

-- 1. The column ----------------------------------------------------------------------------------------

alter table public.pos_shift add column resolved_reason_by uuid;

-- The push never sets it (as the other resolved_* columns); the recount migration's list plus the new column.
-- Before the fill below: the guard refuses a change to a column that is not on its list.
drop trigger guard_fact_update on public.pos_shift;
create trigger guard_fact_update before update on public.pos_shift
  for each row execute function app.guard_fact_update(
    'business_date,expected_cash,difference,flags,client_updated_at,change_seq,received,recount,'
      'resolved_at,resolved_by,resolved_opening_float,resolved_counted_cash,resolved_reason,resolved_reason_by',
    'closed_at:status,closed_at,closed_by,counted,counted_cash,device_expected_cash,close_note,close_recount_reason');

-- TODO: #425 no test runs this fill on a database that already has shifts
update public.pos_shift s set resolved_reason_by = coalesce(
  (select a.actor_user_id from public.audit_log a
   where a.tenant_id = s.tenant_id and a.entity_type = 'pos_shift' and a.entity_id = s.id
     and a.action = 'pos_shift.conflict_cleared'
     and nullif(a.after ->> 'reason', '') is not null
     and coalesce((a.after ->> 'reason_kept')::boolean, false) = false
   order by a.ts desc, a.id desc limit 1),
  s.resolved_by)
where s.resolved_reason is not null;

alter table public.pos_shift
  add constraint pos_shift_resolved_reason_by check (num_nonnulls(resolved_reason, resolved_reason_by) in (0, 2));

-- 2. The document: as 20261209120000_pos_shift_recount.sql, plus `reason_by` in `resolution` ------------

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
      'reason_by', s.resolved_reason_by) end)
  from public.pos_shift s
  where s.tenant_id = p_tenant_id and s.id = p_shift_id
$$;

-- 3. The clearance: as 20261210100000_pos_shift_clear_repick.sql, plus the reason's author ------------------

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
  float_sent boolean;
  count_sent boolean;
  float_resolved boolean;
  count_resolved boolean;
  sent boolean;
  leans boolean;
  stored text;
  stored_by uuid;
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
  -- every comparison can be NULL (no standing recount, no stored count, no resolution), and NULL would skip
  -- the reason: each one is coalesced to false
  float_sent := coalesce(p_opening_float = s.opening_float, false)
    or exists (select 1 from jsonb_array_elements(s.received) r
               where (r -> 'opening' ->> 'opening_float')::bigint = p_opening_float);
  count_sent := p_counted_cash is null
    or coalesce(p_counted_cash = s.counted_cash, false)
    or coalesce(p_counted_cash = (s.recount -> 'close' ->> 'counted_cash')::bigint, false)
    or exists (select 1 from jsonb_array_elements(s.received) r
               where (r -> 'close' ->> 'counted_cash')::bigint = p_counted_cash);
  float_resolved := s.resolved_at is not null and coalesce(p_opening_float = s.resolved_opening_float, false);
  count_resolved := s.resolved_at is not null and p_counted_cash is not null
    and coalesce(p_counted_cash = s.resolved_counted_cash, false);
  sent := float_sent and count_sent;
  leans := (not float_sent and float_resolved) or (not count_sent and count_resolved);
  if not ((float_sent or float_resolved) and (count_sent or count_resolved)) and reason is null then
    return jsonb_build_object('code', 'reason_needed');
  end if;
  -- a typed reason is this person's; a kept one stays its author's (resolved_by is only the latest person)
  stored := coalesce(reason, case when leans then s.resolved_reason end);
  stored_by := case when reason is not null then p_user_id when stored is not null then s.resolved_reason_by end;
  update public.pos_shift x set
    flags = array_remove(x.flags, 'sync_conflict'), resolved_at = now(), resolved_by = p_user_id,
    resolved_opening_float = p_opening_float, resolved_counted_cash = p_counted_cash,
    resolved_reason = stored, resolved_reason_by = stored_by
  where x.tenant_id = p_tenant_id and x.id = p_shift_id
  returning x.change_seq into seq;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_shift.conflict_cleared', 'pos_shift', p_shift_id,
          jsonb_build_object('change_seq', s.change_seq, 'flags', to_jsonb(s.flags),
                             'opening_float', s.opening_float, 'counted_cash', s.counted_cash,
                             'received', s.received, 'recount', s.recount,
                             'resolved_opening_float', s.resolved_opening_float,
                             'resolved_counted_cash', s.resolved_counted_cash,
                             'resolved_reason', s.resolved_reason, 'resolved_reason_by', s.resolved_reason_by,
                             'resolved_by', s.resolved_by, 'resolved_at', s.resolved_at),
          jsonb_build_object('change_seq', seq, 'opening_float', p_opening_float,
                             'counted_cash', p_counted_cash, 'reason', stored, 'reason_by', stored_by,
                             'sent_by_a_device', sent, 'stands_from_resolution', leans,
                             'reason_kept', reason is null and stored is not null,
                             'stands_without_reason', leans and stored is null));
  return jsonb_build_object('code', 'cleared', 'location_id', loc, 'change_seq', seq);
end
$$;

-- Who may run it: as before (20261209110000_pos_shift_conflict.sql, 20261209120000_pos_shift_recount.sql).
revoke all on function app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text) from public;
grant execute on function app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text)
  to service_role;
