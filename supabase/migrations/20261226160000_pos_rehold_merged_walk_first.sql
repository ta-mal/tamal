-- TM-1651: app.pos_sales_rehold_merged runs on every projection, under the location's sync lock,
-- and was meant to walk only the orders merged into this one, by pos_order_merged_into_idx. Its one
-- query joined that walk with pos_order, pos_sales_hold_clear and pos_sales_gap, and the planner
-- could start from the tenant's orders instead (it does while the tables have few statistics): a
-- read of every order of the tenant for each order projected, so a push of 100 orders on a big day
-- went past its statement limit (CI, 2026-12-26, three times). Now the walk comes first, alone
-- and by the index; an order nothing is merged into (nearly all of them) stops there, and the rest
-- reads only the orders the walk found. What it holds is as before
-- (20261210235000_pos_clear_followups.sql).
create or replace function app.pos_sales_rehold_merged(t uuid, loc uuid, p_order_id uuid) returns void
language plpgsql set search_path = ''
as $$
declare
  a record;
  paid numeric;
  chain uuid[];
begin
  with recursive up (id, depth) as (
    select o.id, 1 from public.pos_order o
    where o.tenant_id = t and o.location_id = loc and o.merged_into_order_id = p_order_id
    union
    select o.id, u.depth + 1 from up u
    join public.pos_order o on o.tenant_id = t and o.location_id = loc and o.merged_into_order_id = u.id
    where u.depth < 10
  )
  select array_agg(distinct u.id) into chain from up u where u.id <> p_order_id;
  if chain is null then
    return;  -- nothing is merged into it
  end if;
  for a in
    select o.id, o.business_date, o.merged_into_order_id, o.total, c.merge_target,
           app.pos_sales_hold(t, o.id) as held
    from public.pos_order o
    join public.pos_sales_hold_clear c on c.tenant_id = t and c.order_id = o.id and c.change_seq = o.change_seq
    left join public.pos_sales_gap g on g.tenant_id = t and g.order_id = o.id
    where o.tenant_id = t and o.id = any (chain)
      and o.status = 'closed'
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
