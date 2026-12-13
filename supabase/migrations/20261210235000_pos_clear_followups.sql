-- TM-457: follow-ups of #317 and #318 (issues #457 item 1, #460, #465).
--
-- 1. #465 (proposed, the recommended default; ERMO's rule of #317, "Only if money changes"): a
--    clearance carries over a change that leaves the order's money as the person cleared it when
--    every flag it cleared is `merged_into` or `price_changed`, and the order is held by exactly
--    those flags now. `price_changed` stays on an order once raised (TM-310), so a cleared order
--    that ever had an off-menu line was held again on every change, a table move included; its
--    price was already reviewed, and a new line or any other money change still holds it again.
--    `permission_missing`, `sync_conflict` and `identity_unverified` are untouched: their next
--    change is held again, as before. The order's money (app.pos_order_money) now also has each
--    line's options, which a price_changed clearance reviewed.
-- 2. #460 (as #317; proposed for this row): an acknowledged `merged_away` row (TM-338) stays seen
--    after a change that leaves the order's money and the row as the person saw them (a table
--    move, a note, a receipt printed). The acknowledgement records both
--    (`pos_sales_gap.acknowledged_as`: app.pos_order_money and the row's detail); after each
--    projection, a row whose money and detail are still those moves its acknowledged_seq to the
--    order's present change_seq (app.pos_sales_carry_ack), with an audit row
--    `pos_sales.gap_ack_carried`. Everything that reads acknowledged_seq then reads it as before.
--    Acknowledgements made before this migration have none recorded: listed again on the next
--    change, as before.
-- 3. #457 item 1: once a manager cleared a merged-away order A, a change of the order its lines
--    went into (B stored late, reopened, cancelled or held) left A listed `stale` until the
--    hourly re-project held it: up to an hour of day totals counting the sale twice or not at
--    all, with no held-sales note. Now the projection of an order holds, in the same
--    transaction, every cleared order merged into it (directly or through a chain, at most 10
--    deep) whose approved target is no longer what app.pos_sales_merge_target finds
--    (app.pos_sales_rehold_merged): the row and its detail are those
--    app.pos_sales_project writes for it (TM-318), so the hourly re-project changes nothing.
-- 2 and 3 run in the two entry points of a projection, app.pos_project_order (a push) and
-- app.pos_reproject_order (a re-project, the hourly job and a clearance's re-count), after
-- app.pos_sales_project, under the location's sync lock they already hold.
-- Decision: docs/decisions/pos-sync.md, 2026-12-10 "A cleared or seen sale stays so while its
-- money is as the person saw it" (proposed).

-- 1. ------------------------------------------------------------------------------------------------
-- As 20261210210317_pos_merge_clear_carries.sql, carrying a clearance of merged_into and
-- price_changed (either or both) too.
create or replace function app.pos_sales_carry_clear(t uuid, p_order_id uuid) returns void
language plpgsql set search_path = ''
as $$
declare
  c public.pos_sales_hold_clear;
  seq bigint;
begin
  select o.change_seq into seq from public.pos_order o where o.tenant_id = t and o.id = p_order_id;
  select * into c from public.pos_sales_hold_clear x where x.tenant_id = t and x.order_id = p_order_id;
  if c.id is null or seq is null or c.change_seq >= seq or c.money is null
     or coalesce(cardinality(c.flags), 0) = 0
     or not (c.flags <@ array['merged_into', 'price_changed']::text[])
     or app.pos_sales_hold(t, p_order_id) is distinct from c.flags
     or c.money is distinct from app.pos_order_money(t, p_order_id) then
    return;
  end if;
  update public.pos_sales_hold_clear x set change_seq = seq where x.tenant_id = t and x.id = c.id;
  insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (t, 'system', 'pos', 'pos_sales.hold_carried', 'pos_order', p_order_id,
          jsonb_build_object('change_seq', c.change_seq),
          jsonb_build_object('change_seq', seq, 'cleared_by', c.cleared_by, 'flags', to_jsonb(c.flags),
                             'reason', 'the order''s money is as cleared')
            || case when c.merge_target is not null then jsonb_build_object('lines_count_in', c.merge_target)
                    else '{}'::jsonb end);
end
$$;
revoke all on function app.pos_sales_carry_clear(uuid, uuid) from public;

-- As 20261210210317_pos_merge_clear_carries.sql, plus each line's options (group, option, price,
-- times taken; not their names): a price_changed clearance reviewed them (an option off the
-- catalog raises it), so another option at the same line price is a change to look at again.
-- A clearance recorded before this migration has no options in its money: its order is held again
-- on its next change, as before #317 (the safe direction).
create or replace function app.pos_order_money(p_tenant_id uuid, p_order_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'status', o.status, 'business_date', o.business_date, 'merged_into', o.merged_into_order_id,
    'subtotal', o.subtotal, 'discount', o.discount_total, 'tax', o.tax, 'total', o.total, 'tip', o.tip,
    'order_discount', app.pos_discount_money(o.discount),
    'lines', (select coalesce(jsonb_agg(x.j order by x.j::text), '[]'::jsonb)
              from (select jsonb_build_object(
                             'item', l.menu_item_id, 'qty', l.qty, 'price', l.price, 'tax_rate', l.tax_rate,
                             'gross', l.gross, 'discount', l.discount_total, 'net', l.net, 'tax', l.tax,
                             'void', l.void_at is not null, 'line_discount', app.pos_discount_money(l.discount),
                             'options', (select coalesce(jsonb_agg(m.j order by m.j::text), '[]'::jsonb)
                                         from (select jsonb_build_object('group', e -> 'group_id',
                                                                         'option', e -> 'option_id',
                                                                         'price_delta', e -> 'price_delta',
                                                                         'qty', e -> 'qty') as j
                                               from jsonb_array_elements(l.modifiers) e) m)) as j
                    from public.pos_order_line l
                    where l.tenant_id = o.tenant_id and l.order_id = o.id and l.superseded_by is null) x),
    'payments', (select coalesce(jsonb_agg(x.j order by x.j::text), '[]'::jsonb)
                 from (select jsonb_build_object('method', y.method, 'amount', y.amount, 'tip', y.tip) as j
                       from public.pos_payment y
                       where y.tenant_id = o.tenant_id and y.order_id = o.id and y.reversal_at is null) x))
  from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id
$$;
revoke all on function app.pos_order_money(uuid, uuid) from public;

-- 2. ------------------------------------------------------------------------------------------------
-- acknowledged_as: what the person saw when they acknowledged the row: {money, detail}.
alter table public.pos_sales_gap add column acknowledged_as jsonb;

-- As 20261208220200_pos_gap_acknowledge.sql, recording what the person saw.
create or replace function app.pos_sales_acknowledge_gap(p_tenant_id uuid, p_order_id uuid, p_change_seq bigint, p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  loc uuid;
  seq bigint;
  why text;
  g record;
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
    values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.gap_acknowledge_refused', 'pos_order', p_order_id,
            jsonb_build_object('reason', why));
    return jsonb_build_object('code', 'forbidden', 'reason', why);
  end if;
  perform app.lock_sync(p_tenant_id, loc);
  select o.change_seq into seq from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if seq is distinct from p_change_seq then
    return jsonb_build_object('code', 'changed', 'change_seq', seq);
  end if;
  select x.reason, x.detail into g from public.pos_sales_gap x where x.tenant_id = p_tenant_id and x.order_id = p_order_id;
  if g.reason is distinct from 'merged_away' then
    return jsonb_build_object('code', 'not_informational');
  end if;
  update public.pos_sales_gap x
  set acknowledged_seq = seq, acknowledged_by = p_user_id,
      acknowledged_as = jsonb_build_object('money', app.pos_order_money(p_tenant_id, p_order_id), 'detail', g.detail)
  where x.tenant_id = p_tenant_id and x.order_id = p_order_id;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.gap_acknowledged', 'pos_order', p_order_id,
          jsonb_build_object('reason', g.reason, 'detail', g.detail), jsonb_build_object('change_seq', seq));
  return jsonb_build_object('code', 'acknowledged', 'location_id', loc);
end
$$;

-- An acknowledged merged_away row whose order changed since, with its money and the row as the
-- person saw them, stays acknowledged at the order's present change_seq.
create function app.pos_sales_carry_ack(t uuid, p_order_id uuid) returns void
language plpgsql set search_path = ''
as $$
declare
  g public.pos_sales_gap;
  seq bigint;
begin
  select o.change_seq into seq from public.pos_order o where o.tenant_id = t and o.id = p_order_id;
  select * into g from public.pos_sales_gap x where x.tenant_id = t and x.order_id = p_order_id;
  if g.id is null or seq is null or g.reason is distinct from 'merged_away' or g.acknowledged_seq is null
     or g.acknowledged_seq >= seq or g.acknowledged_as is null
     or g.acknowledged_as is distinct from
        jsonb_build_object('money', app.pos_order_money(t, p_order_id), 'detail', g.detail) then
    return;
  end if;
  update public.pos_sales_gap x set acknowledged_seq = seq where x.tenant_id = t and x.id = g.id;
  insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (t, 'system', 'pos', 'pos_sales.gap_ack_carried', 'pos_order', p_order_id,
          jsonb_build_object('change_seq', g.acknowledged_seq),
          jsonb_build_object('change_seq', seq, 'acknowledged_by', g.acknowledged_by,
                             'reason', 'the order''s money and its row are as seen'));
end
$$;
revoke all on function app.pos_sales_carry_ack(uuid, uuid) from public;

-- 3. ------------------------------------------------------------------------------------------------
-- The walk below runs on every projection, under the location's sync lock: by an index.
create index pos_order_merged_into_idx on public.pos_order (tenant_id, location_id, merged_into_order_id)
  where merged_into_order_id is not null;

-- The cleared orders merged into p_order_id (through a chain too) whose clearance approved a
-- target that is no longer what app.pos_sales_merge_target finds: held `held: merged_into` as
-- app.pos_sales_project holds them (the same row and detail), their facts kept as cleared. Today
-- app.pos_sales_merge_target names only an order merged nowhere, so the first level is the one
-- that changes; the deeper ones are kept for a target found through a chain (#457 item 2).
-- It only holds: once the target counts again as the person approved, the next re-project of the
-- held order (the hourly job lists it) writes it as cleared again, nothing moving.
create function app.pos_sales_rehold_merged(t uuid, loc uuid, p_order_id uuid) returns void
language plpgsql set search_path = ''
as $$
declare
  a record;
  paid numeric;
begin
  for a in
    with recursive up (id, depth) as (
      select o.id, 1 from public.pos_order o
      where o.tenant_id = t and o.location_id = loc and o.merged_into_order_id = p_order_id
      union
      select o.id, u.depth + 1 from up u
      join public.pos_order o on o.tenant_id = t and o.location_id = loc and o.merged_into_order_id = u.id
      where u.depth < 10
    )
    select o.id, o.business_date, o.merged_into_order_id, o.total, c.merge_target,
           app.pos_sales_hold(t, o.id) as held
    from (select distinct u.id from up u where u.id <> p_order_id) x
    join public.pos_order o on o.tenant_id = t and o.id = x.id
    join public.pos_sales_hold_clear c on c.tenant_id = t and c.order_id = o.id and c.change_seq = o.change_seq
    left join public.pos_sales_gap g on g.tenant_id = t and g.order_id = o.id
    where o.status = 'closed'
      and (g.reason is null or not (g.reason like 'held: %' or g.reason in ('before cut-over', 'refused')))
      and exists (select 1 from public.pos_order_line l
                  where l.tenant_id = t and l.order_id = o.id and l.void_at is null and l.superseded_by is null)
      and c.merge_target is distinct from app.pos_sales_merge_target(t, loc, o.id)
    order by o.business_date, o.id
  loop
    continue when not ('merged_into' = any (a.held));
    select coalesce(sum(y.amount), 0) into paid from public.pos_payment y
    where y.tenant_id = t and y.order_id = a.id and y.reversal_at is null;
    perform app.pos_sales_gap_note(t, loc, a.id, a.business_date, 'held: merged_into',
      format('flagged %s, cleared; merged into order %s, which %s count its lines: its facts keep the cleared '
             'version until it is cleared again; live payments %s of a total of %s centavos',
             array_to_string(a.held, ', '), a.merged_into_order_id,
             case when a.merge_target is null then 'may now also' else 'no longer can' end, paid, a.total));
  end loop;
end
$$;
revoke all on function app.pos_sales_rehold_merged(uuid, uuid, uuid) from public;

-- 2 and 3 in the entry points. As 20261208200000_pos_sales_facts.sql (a push) and
-- 20261209180000_pos_reproject_chunk.sql (a re-project), then the two steps above.
create or replace function app.pos_project_order(p_device_id uuid, p_order_id uuid, p_facts jsonb) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  why text;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  why := app.pos_sales_project(t, loc, p_order_id, p_facts);
  perform app.pos_sales_carry_ack(t, p_order_id);
  perform app.pos_sales_rehold_merged(t, loc, p_order_id);
  return why;
end
$$;

create or replace function app.pos_reproject_order(p_tenant_id uuid, p_order_id uuid, p_facts jsonb) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  loc uuid;
  why text;
begin
  select o.location_id into loc from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    raise exception 'pos facts: order % is not an order of this tenant', p_order_id
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  perform app.pos_lock_sync_once(p_tenant_id, loc);
  why := app.pos_sales_project(p_tenant_id, loc, p_order_id, p_facts);
  perform app.pos_sales_carry_ack(p_tenant_id, p_order_id);
  perform app.pos_sales_rehold_merged(p_tenant_id, loc, p_order_id);
  return why;
end
$$;
