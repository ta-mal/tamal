-- TM-368 (contract v0.12, docs/tamal/03-api-contract.md section 5.9): re-picking what stands on a held cash
-- shift needs no new reason.
--
-- A held shift lists the float and count that stand: after an earlier clearance, the resolution's
-- (resolved_opening_float, resolved_counted_cash). When a device's new value holds the shift again, a person
-- who keeps what stands sends those values back. Until now `sent` compared them only with the kept columns,
-- `received` and the standing recount, so a value an earlier clearance had typed with a reason needed a reason
-- again (422 validation_error). Now:
-- 1. a value equal to the standing resolution's is taken as sent: a person allowed to clear already justified
--    it, and that reason is on record;
-- 2. with no new reason, the earlier resolved_reason is kept while a value it justified still stands (one that
--    only the earlier resolution has, no device sent), so the record still says why; a pick of values devices
--    sent keeps no reason;
-- 3. the audit row's `after` says which: `sent_by_a_device` (as before: every value a device sent),
--    `stands_from_resolution` (some value only the earlier resolution has) and `reason_kept` (the stored
--    `reason` is the earlier person's, not typed now); `before` adds `resolved_by` and `resolved_at`, so the
--    kept reason's author stays on record. A clearance that keeps a typed float but types a new count with a
--    new reason stores only the new reason; the earlier one stays in this row's `before`.
-- Same signature and grants as 20261209120000_pos_shift_recount.sql.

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
  -- TODO: #417 a kept reason should name who wrote it (resolved_by is the latest person)
  stored := coalesce(reason, case when leans then s.resolved_reason end);
  update public.pos_shift x set
    flags = array_remove(x.flags, 'sync_conflict'), resolved_at = now(), resolved_by = p_user_id,
    resolved_opening_float = p_opening_float, resolved_counted_cash = p_counted_cash,
    resolved_reason = stored
  where x.tenant_id = p_tenant_id and x.id = p_shift_id
  returning x.change_seq into seq;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_shift.conflict_cleared', 'pos_shift', p_shift_id,
          jsonb_build_object('change_seq', s.change_seq, 'flags', to_jsonb(s.flags),
                             'opening_float', s.opening_float, 'counted_cash', s.counted_cash,
                             'received', s.received, 'recount', s.recount,
                             'resolved_opening_float', s.resolved_opening_float,
                             'resolved_counted_cash', s.resolved_counted_cash,
                             'resolved_reason', s.resolved_reason, 'resolved_by', s.resolved_by,
                             'resolved_at', s.resolved_at),
          jsonb_build_object('change_seq', seq, 'opening_float', p_opening_float,
                             'counted_cash', p_counted_cash, 'reason', stored, 'sent_by_a_device', sent,
                             'stands_from_resolution', leans,
                             'reason_kept', reason is null and stored is not null));
  return jsonb_build_object('code', 'cleared', 'location_id', loc, 'change_seq', seq);
end
$$;

-- Who may run it: as before (20261209110000_pos_shift_conflict.sql, 20261209120000_pos_shift_recount.sql).
revoke all on function app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text) from public;
grant execute on function app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text)
  to service_role;
