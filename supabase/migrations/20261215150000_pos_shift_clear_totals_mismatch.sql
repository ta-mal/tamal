-- #732 (contract v0.35): a cash shift flagged totals_mismatch (a close with no count rows, #718) is listed for a
-- person and cleared with the same clearance as a sync_conflict shift. Only two lines differ from
-- 20261210140000_pos_shift_reason_by.sql: the shift counts as held with either flag, and the clearance removes both.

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
  elsif not (s.flags && array['sync_conflict', 'totals_mismatch']) then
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
    flags = array_remove(array_remove(x.flags, 'sync_conflict'), 'totals_mismatch'),
    resolved_at = now(), resolved_by = p_user_id,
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

revoke all on function app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text) from public;
grant execute on function app.pos_shift_clear_conflict(uuid, uuid, bigint, uuid, bigint, bigint, text)
  to service_role;
