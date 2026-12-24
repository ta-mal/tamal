-- TM-1470: a price that turns out to be wrong is taken back (a cancelled purchase, an undone import), but a count taken while it
-- was the price of record kept it for good: cancelling a 5 kg receipt typed as $100,000 left a false surplus of $98,000 in the
-- income statement. When a price goes, the counts that used it take the cost that is left for their day. The ledger is append-only,
-- so what the count wrote is written back at the old cost and again at the new one: the stock does not move, only the money.
-- With no price left the difference has no cost, as in a count of an ingredient that never had one.
create function app.recost_counts() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  cost numeric;
begin
  for c in
    select k.id, k.location_id, k.closed_at, x.id as expected_id, d.day, m.qty, m.value
    from public.stock_count k
    join public.stock_count_line l on l.tenant_id = k.tenant_id and l.count_id = k.id and l.ingredient_id = old.ingredient_id
    join public.stock_count_expected x on x.tenant_id = l.tenant_id and x.count_line_id = l.id
    cross join lateral (select app.menu_business_day(k.tenant_id, k.location_id, k.closed_at) as day) d
    cross join lateral (
      select sum(s.qty_delta) as qty, sum(s.value)::bigint as value from public.stock_movement s
      where s.tenant_id = k.tenant_id and s.source_type = 'stock_count' and s.source_id = k.id and s.kind = 'count_adjustment'
        and s.ingredient_id = old.ingredient_id) m
    where k.tenant_id = old.tenant_id and k.status = 'closed' and k.closed_at >= old.created_at
      and x.unit_cost = old.unit_price_net and d.day >= old.effective_from
  loop
    cost := app.ingredient_cost(old.ingredient_id, false, c.day);
    continue when cost is not distinct from old.unit_price_net;
    update public.stock_count_expected set unit_cost = cost where id = c.expected_id;
    if c.qty <> 0 then
      insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                         business_date, source_type, source_id)
      values (old.tenant_id, c.location_id, old.ingredient_id, 'count_adjustment', - c.qty, old.unit_price_net, - c.value, c.closed_at,
              c.day, 'stock_count', c.id),
             (old.tenant_id, c.location_id, old.ingredient_id, 'count_adjustment', c.qty, cost, round(c.qty * cost * 100)::bigint,
              c.closed_at, c.day, 'stock_count', c.id);
    end if;
  end loop;
  return null;
end
$$;
revoke all on function app.recost_counts() from public, anon, authenticated, service_role;

create trigger recost_counts after delete on public.ingredient_price
  for each row execute function app.recost_counts();
