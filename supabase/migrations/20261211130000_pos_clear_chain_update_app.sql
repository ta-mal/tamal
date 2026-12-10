-- TM-472 (#472 point 1, contract v0.20.1): an app before v0.20 that clears a held merge whose lines
-- would go down a chain is told to update, not that the sale changed.
--
-- 20261211000000_pos_merge_chain_tickets.sql refused such a clear (no lines_go_to_order_id sent,
-- the lines would go past merged_into_order_id) with `changed`, a 409 version_conflict ("this
-- sale changed, look again"). The app reloads, shows the same row, and gets the same answer
-- every time: it can never clear the chain, and nothing tells the person why. The refusal now
-- answers `update_app`, which the API turns into 426 upgrade_required ("update the app"). Still
-- nothing is written, and an app that sends the field is checked as before. This resolves the
-- `TODO: #472` in that migration (left there: migrations are append-only).
-- Decision: docs/decisions/pos-sync.md, 2026-12-10 "An old app is told to update to clear a merge
-- chain; the shift report counts a cleared merge as no ticket" (proposed).

-- As 20261211000000_pos_merge_chain_tickets.sql, with one change: the not-checked branch answers
-- `update_app` instead of `changed`.
create or replace function app.pos_sales_clear_hold(
  p_tenant_id uuid, p_order_id uuid, p_change_seq bigint, p_user_id uuid, p_lines_to uuid, p_check_lines boolean
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  loc uuid;
  seq bigint;
  why text;
  g record;
  held text[];
  was jsonb;
  now_is jsonb;
  moves_to uuid;
begin
  select o.location_id into loc from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    return jsonb_build_object('code', 'not_found');
  end if;
  why := app.pos_sales_approver(p_tenant_id, loc, p_user_id);
  if why = 'not_member' then
    return jsonb_build_object('code', 'not_found');
  elsif why is not null then
    insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, after)
    values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.hold_refused', 'pos_order', p_order_id,
            jsonb_build_object('reason', why));
    return jsonb_build_object('code', 'forbidden', 'reason', why);
  end if;
  perform app.lock_sync(p_tenant_id, loc);
  select o.change_seq into seq from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if seq is distinct from p_change_seq then
    return jsonb_build_object('code', 'changed', 'change_seq', seq);
  end if;
  select x.reason, x.detail into g from public.pos_sales_gap x where x.tenant_id = p_tenant_id and x.order_id = p_order_id;
  if g.reason is null or g.reason not like 'held: %' then
    return jsonb_build_object('code', 'not_held');
  end if;
  held := app.pos_sales_hold(p_tenant_id, p_order_id);
  if g.reason = 'held: merged_into'
     and exists (select 1 from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id and o.status = 'closed') then
    moves_to := app.pos_sales_merge_target(p_tenant_id, loc, p_order_id);
  end if;
  -- Checked: the lines go where the person saw. Not checked (an app before v0.20): it saw only
  -- `merged_into_order_id`, so lines that would go further down a chain are refused, and since
  -- #472 the answer says to update the app: reloading would only show the same row again.
  if coalesce(p_check_lines, false) then
    if moves_to is distinct from p_lines_to then
      return jsonb_build_object('code', 'changed', 'change_seq', seq);
    end if;
  elsif moves_to is not null
        and moves_to is distinct from (select o.merged_into_order_id from public.pos_order o
                                       where o.tenant_id = p_tenant_id and o.id = p_order_id) then
    return jsonb_build_object('code', 'update_app', 'change_seq', seq);
  end if;
  select jsonb_build_object('status', s.status, 'total', s.total,
           'paid', (select coalesce(sum(y.amount), 0) from public.payment y where y.tenant_id = s.tenant_id and y.ticket_id = s.id))
    into was
  from public.sale_ticket s where s.tenant_id = p_tenant_id and s.id = app.pos_sales_fact_id(p_tenant_id, 'order', p_order_id);
  select jsonb_build_object('status', o.status, 'total', o.total,
           'paid', (select coalesce(sum(y.amount), 0) from public.pos_payment y
                    where y.tenant_id = o.tenant_id and y.order_id = o.id and y.reversal_at is null))
    into now_is
  from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  insert into public.pos_sales_hold_clear as c (tenant_id, location_id, order_id, change_seq, flags, cleared_by,
                                                merge_target, money)
  values (p_tenant_id, loc, p_order_id, seq, held, p_user_id, moves_to, app.pos_order_money(p_tenant_id, p_order_id))
  on conflict (tenant_id, order_id) do update
    set change_seq = excluded.change_seq, flags = excluded.flags, cleared_by = excluded.cleared_by,
        merge_target = excluded.merge_target, money = excluded.money;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.hold_cleared', 'pos_order', p_order_id,
          jsonb_build_object('reason', g.reason, 'detail', g.detail, 'ticket', was),
          jsonb_build_object('change_seq', seq, 'flags', to_jsonb(held), 'order', now_is)
            || case when moves_to is not null then jsonb_build_object('lines_count_in', moves_to) else '{}'::jsonb end
            || jsonb_build_object('lines_checked', coalesce(p_check_lines, false))
            || case when coalesce(p_check_lines, false) then jsonb_build_object('lines_seen', p_lines_to)
                    else '{}'::jsonb end);
  return jsonb_build_object('code', 'cleared', 'location_id', loc, 'flags', to_jsonb(held));
end
$$;
revoke all on function app.pos_sales_clear_hold(uuid, uuid, bigint, uuid, uuid, boolean) from public;
grant execute on function app.pos_sales_clear_hold(uuid, uuid, bigint, uuid, uuid, boolean) to service_role;
