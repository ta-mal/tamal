-- TM-338: a merged_away row leaves the reconcile once a manager has accounted for it.
--
-- A merged_away gap (TM-333) is informational: the order's ticket is whole (its voids, no sale) and
-- the row only says where the voids are. Nothing could clear it, so it stayed in app.pos_sales_gaps
-- for good, and the hourly re-project (#313) would visit it every hour. As issue #338 says, a
-- manager now acknowledges it:
-- - app.pos_sales_acknowledge_gap: an owner, admin or manager of the order's location (as
--   app.pos_sales_clear_hold: app.pos_sales_approver, audit-logged, refusals too) acknowledges the
--   order's merged_away row for the change_seq the reconcile showed them (`changed` if the order
--   moved since). Only merged_away rows (`not_informational` otherwise: a held or not-whole order
--   is cleared or fixed, never acknowledged away). It writes no fact.
-- - app.pos_sales_gaps leaves out a merged_away row acknowledged at the order's present change_seq.
--   The row itself stays (the projection keeps noting it, so a re-project neither writes nor brings
--   it back); the next change of the order moves its change_seq and lists it again.
-- payments_differ, which the issue also names, stays listed until the money is fixed: it says the
-- payments do not add up, which is not information but a problem.
-- Decision: docs/decisions/pos-sync.md, 2026-12-08 "A manager acknowledges a merged_away row"
-- (proposed).

-- acknowledged_seq: the order's change_seq when an owner, admin or manager acknowledged this
-- merged_away row (app.pos_sales_acknowledge_gap); the reconcile leaves it out while the order is
-- still at it. acknowledged_by: who did.
alter table public.pos_sales_gap
  add column acknowledged_seq bigint,
  add column acknowledged_by uuid references public.app_user (id) on delete restrict;
create index pos_sales_gap_acknowledged_by_idx on public.pos_sales_gap (acknowledged_by);
select app.tag('public.pos_sales_gap', 'unit=sequence', array['acknowledged_seq']);

-- Answers {code, location_id}: `acknowledged`, `not_found` (no such order, or the person is not in
-- the tenant), `forbidden` (with an audit row), `changed` (with the present change_seq) or
-- `not_informational` (its gap is not merged_away, or it has none).
create function app.pos_sales_acknowledge_gap(p_tenant_id uuid, p_order_id uuid, p_change_seq bigint, p_user_id uuid)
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
  update public.pos_sales_gap x set acknowledged_seq = seq, acknowledged_by = p_user_id
  where x.tenant_id = p_tenant_id and x.order_id = p_order_id
    and (x.acknowledged_seq, x.acknowledged_by) is distinct from (seq, p_user_id);
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.gap_acknowledged', 'pos_order', p_order_id,
          jsonb_build_object('reason', g.reason, 'detail', g.detail), jsonb_build_object('change_seq', seq));
  return jsonb_build_object('code', 'acknowledged', 'location_id', loc);
end
$$;

-- As 20261208200000_pos_sales_facts.sql section 5, leaving out a merged_away row acknowledged at
-- the order's present change_seq.
create or replace function app.pos_sales_gaps(
  p_tenant_id uuid, p_location_id uuid default null, p_from date default null, p_to date default null
) returns table (order_id uuid, location_id uuid, business_date date, reason text, detail text, change_seq bigint)
language sql stable security definer set search_path = ''
as $$
  select x.id, x.location_id, x.business_date,
         coalesce(x.reason, case when x.ticket_status is null then 'missing' else 'stale' end),
         coalesce(x.detail, case when x.ticket_status is null then 'a closed or cancelled order has no ticket'
                                 else 'the ticket does not say what its order says' end),
         x.change_seq
  from (
    select o.id, o.location_id, o.business_date, o.status, o.change_seq,
           o.merged_into_order_id is not null and not app.pos_order_live(o.tenant_id, o.id) as emptied,
           s.status as ticket_status, g.reason, g.detail,
           g.reason = 'merged_away' and g.acknowledged_seq is not distinct from o.change_seq as acknowledged
    from public.pos_order o
    left join public.sale_ticket s on s.tenant_id = o.tenant_id and s.id = app.pos_sales_fact_id(o.tenant_id, 'order', o.id)
    left join public.pos_sales_gap g on g.tenant_id = o.tenant_id and g.order_id = o.id
    where o.tenant_id = p_tenant_id and (p_location_id is null or o.location_id = p_location_id)
      and (p_from is null or o.business_date >= p_from) and (p_to is null or o.business_date <= p_to)
  ) x
  where not coalesce(x.acknowledged, false)
    and (x.reason is not null
         or (x.ticket_status is null and not x.emptied and x.status <> 'open')
         or (x.ticket_status is not null
             and (x.emptied or x.status = 'open' or (x.status = 'closed') <> (x.ticket_status = 'paid'))))
  order by x.business_date, x.id
$$;

revoke all on function app.pos_sales_acknowledge_gap(uuid, uuid, bigint, uuid) from public;
grant execute on function app.pos_sales_acknowledge_gap(uuid, uuid, bigint, uuid) to service_role;
