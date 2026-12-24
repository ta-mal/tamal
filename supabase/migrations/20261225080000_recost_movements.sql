-- TM-1470, TM-1472: a price that turns out to be wrong is taken back (a cancelled purchase, an undone import), but what was sold,
-- wasted, adjusted or counted while it was the price of record kept it for good: cancelling a 5 kg receipt typed as $100,000 left a
-- false surplus of $98,000 in the income statement. When a price goes, those movements take the cost that is left for their day
-- (null when there is none, as for an ingredient that never had a price).
--
-- The ledger stays append-only in what happened (quantity, kind, moment, source); only what it was worth can be corrected, and only
-- by app.recost_movements: nobody has a grant to update the table, and the owner of it only does so from a trigger. The cost taken back is still in the cancelled purchase.
create function app.block_movement_change() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and to_jsonb(new) - array['unit_cost', 'value'] = to_jsonb(old) - array['unit_cost', 'value'] then
    return new;
  end if;
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end
$$;
drop trigger no_row_mutation on public.stock_movement;
create trigger no_row_mutation before update or delete on public.stock_movement
  for each row execute function app.block_movement_change();

create function app.recost_movements() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  entries uuid[];
begin
  with used as (
    select m.id, m.created_at, case
      -- a return and the waste of a cancelled dish cost what its sale did
      when m.source_type = 'order_line' then coalesce((
        select s.business_date from public.stock_movement s
        where s.tenant_id = m.tenant_id and s.source_type = 'order_line' and s.source_line_id = m.source_line_id
          and s.kind = 'sale' and s.ingredient_id = m.ingredient_id), m.business_date)
      -- waste takes the cost of the day it is written down, its undo that of the waste it undoes
      when m.source_type = 'waste' then coalesce((
        select s.business_date from public.waste_entry w
        join public.stock_movement s on s.tenant_id = w.tenant_id and s.source_type = 'order_line' and s.source_line_id = w.order_line_id
         and s.kind = 'sale' and s.ingredient_id = m.ingredient_id
        where w.tenant_id = m.tenant_id and w.id = m.source_id),
        app.menu_business_day(m.tenant_id, m.location_id, coalesce((
          select u.created_at from public.stock_movement u where u.tenant_id = m.tenant_id and u.id = m.source_line_id), m.created_at)))
      else m.business_date end as day
    from public.stock_movement m
    where m.tenant_id = old.tenant_id and m.ingredient_id = old.ingredient_id and m.unit_cost = old.unit_price_net
      and m.kind not in ('purchase', 'purchase_reversal')
  ), changed as (
    update public.stock_movement m set unit_cost = c.cost, value = round(m.qty_delta * c.cost * 100)::bigint
    from used u cross join lateral (select app.ingredient_cost(old.ingredient_id, false, u.day) as cost) c
    where m.id = u.id and u.day >= old.effective_from and c.cost is distinct from old.unit_price_net
      and not exists (  -- another price that still stands explains the same cost
        select 1 from public.ingredient_price p
        where p.tenant_id = old.tenant_id and p.ingredient_id = old.ingredient_id and p.unit_price_net = old.unit_price_net
          and p.created_at <= u.created_at and p.effective_from <= u.day)
    returning m.source_type, m.source_id)
  select array_agg(distinct c.source_id) into entries from changed c where c.source_type = 'waste';

  update public.stock_count_expected x set unit_cost = c.cost
  from public.stock_count k
  join public.stock_count_line l on l.tenant_id = k.tenant_id and l.count_id = k.id
  cross join lateral (select app.menu_business_day(k.tenant_id, k.location_id, k.closed_at) as day) d
  cross join lateral (select app.ingredient_cost(l.ingredient_id, false, d.day) as cost) c
  where k.tenant_id = old.tenant_id and l.ingredient_id = old.ingredient_id and k.status = 'closed'
    and x.tenant_id = l.tenant_id and x.count_line_id = l.id and x.unit_cost = old.unit_price_net
    and d.day >= old.effective_from and c.cost is distinct from old.unit_price_net
    and not exists (
      select 1 from public.ingredient_price p
      where p.tenant_id = old.tenant_id and p.ingredient_id = old.ingredient_id and p.unit_price_net = old.unit_price_net
        and p.created_at <= x.created_at and p.effective_from <= d.day);

  -- what each entry says it cost is the sum of its movements
  update public.waste_entry_cost e set value = v.value
  from (select m.source_id, sum(- m.value)::bigint as value from public.stock_movement m
        where m.tenant_id = old.tenant_id and m.source_type = 'waste' and m.source_id = any (entries) group by m.source_id) v
  where e.tenant_id = old.tenant_id and e.waste_entry_id = v.source_id and v.value is not null;
  delete from public.waste_entry_cost e
  where e.tenant_id = old.tenant_id and e.waste_entry_id = any (entries) and not exists (
    select 1 from public.stock_movement m
    where m.tenant_id = e.tenant_id and m.source_type = 'waste' and m.source_id = e.waste_entry_id and m.value is not null);
  return null;
end
$$;
revoke all on function app.block_movement_change(), app.recost_movements() from public, anon, authenticated, service_role;

create trigger recost_movements after delete on public.ingredient_price
  for each row execute function app.recost_movements();
