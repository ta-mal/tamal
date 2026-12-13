-- #342: a later duplicate end from any tablet does not undo a cancel-then-merge kept in one push.
--
-- TM-339 (20261208220000_pos_merge_order.sql) decides an end and a merge stored in the same write
-- by the tablet's own clock: the order keeps its facts when its latest closed/cancelled/reopened
-- event is an end matching its present status, from the device of its first merged_out event,
-- strictly before that event. It took the latest such event across every device. A second tablet
-- that cancelled the same order offline and pushed later stores its own `cancelled` event (under
-- itself, with its own later `at`); the order's status, reopen_count and so ended_seq and
-- merged_seq do not move, so the next projection read that event, found another device, and the
-- order dropped its cancellation from the report (issue #342, minor finding of the #341 review).
--
-- Now the end event is the merging device's own: its latest closed/cancelled/reopened event
-- strictly before its merged_out event. It must be an end matching the present status (a reopen
-- there answers false), and no `reopened` event from any device may stand at or after it. Ends
-- after the merge, or from other tablets, are never read: a duplicate end cannot undo the facts.
-- A reopen from another tablet in a later push changes reopen_count, so ended_seq too, and the
-- order no longer reaches this function; the `reopened` check covers the backfilled rows, where
-- events of several tablets share equal numbers (TM-339 known limits), and errs toward no facts.
-- Sales cannot move: the function is reached only for an emptied merged-away order, whose kept
-- ticket is voids_only (TM-337). Same signature, so pos_sales_project and the grants are unchanged.
-- Decision: docs/decisions/pos-sync.md, 2026-12-08 "A later duplicate end does not undo a kept
-- cancel-then-merge" (proposed).

create or replace function app.pos_order_ended_before_merge_on_device(t uuid, p_order_id uuid, st app.order_status)
returns boolean
language sql stable set search_path = ''
as $$
  select coalesce((
    select e.kind::text = st::text
           and not exists (select 1 from public.pos_order_event r
                           where r.tenant_id = t and r.order_id = p_order_id
                             and r.kind = 'reopened' and r.at >= e.at)
    from (select x.device_id, x.at from public.pos_order_event x
          where x.tenant_id = t and x.order_id = p_order_id and x.kind = 'merged_out'
          order by x.at, x.id limit 1) m
    cross join lateral (select x.kind, x.at from public.pos_order_event x
                        where x.tenant_id = t and x.order_id = p_order_id
                          and x.device_id = m.device_id and x.at < m.at
                          and x.kind in ('closed', 'cancelled', 'reopened')
                        order by x.at desc, x.id desc limit 1) e
  ), false)
$$;
revoke all on function app.pos_order_ended_before_merge_on_device(uuid, uuid, app.order_status) from public;
