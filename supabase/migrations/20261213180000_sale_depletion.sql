-- TM-182: a sale discounts the inventory by recipe, in the background (the sale path is not touched).
--
-- app.deplete_sales(p_batch, p_tenant, p_since) is the one call of the 30 s job (`mermia_api.depletion`), by the service connection only. It takes a
-- job-wide advisory lock (a second worker gets null and does nothing), then, tenant by tenant, app.inventory_lock(tenant) (so it
-- serializes with an adjustment's opening-balance check) and at most p_batch lines of each kind of pending work. All of it is in
-- the caller's transaction: the locks are released when it ends. Lines are looked at when stored or changed in the last 7 days (`updated_at`, the server's clock).
--   1. A line with a first `sent_at` and no 'sale' movement yet (not superseded; not voided, or voided after it was prepared) takes
--      the recipe of record of its menu item on the location's business day of `sent_at` (app.menu_business_day), x qty / the
--      recipe's yield_qty (1 when unset: the same share recipe_cost uses). recipe_line.qty_base is the NET usable quantity (recipe_cost
--      divides by the yield), stock is GROSS: a bought ingredient is taken as qty_base x 100 / yield_pct (the line's yield_override_pct,
--      else the ingredient's default_yield_pct); a yield of 0 or null raises for that line (skipped, its id returned), no number is
--      invented. A sub-recipe line has no yield (it is in the sub-recipe's yield_qty). Each chosen option's
--      modifier_option_effect.qty_delta (base unit, signed; costing does not use it) x the option's qty x line qty is taken as stated,
--      with no yield. A sub-recipe line is taken as the prepared ingredient it produces (not exploded to raw).
--      One 'sale' movement per (line, ingredient): source order_line, source_id the order, source_line_id the line, occurred_at
--      `sent_at`, unit_cost app.ingredient_cost that day, value signed. What nets to zero or less writes nothing. The ledger's unique
--      key makes a retry a no-op. A line whose item has recipes but none of record that day, or one with no lines, writes nothing: it is counted. An item that
--      never had a recipe is not looked at.
--   2. A voided line that was depleted: before preparation (void_was_prepared false) 'sale_return' movements give back exactly what
--      was taken; after it, the food was made and thrown away, so the sale is reclassified: the same 'sale_return' and a
--      waste_entry (source 'void', one per line) with 'waste' movements of the same quantities and costs (source waste, id the
--      entry), so on-hand does not fall twice. A line voided before the job ever depleted it writes nothing (before preparation).
-- p_tenant narrows the run to one tenant and p_since replaces the 7 days (tests, a rerun by hand); the job passes none.
-- A line that raises is skipped (its own savepoint) and returned by id; the rest go on. Stock may go below zero.
-- Returns {sold, returned, wasted, no_recipe, no_recipe_ids, failed_ids, busy_tenants}, or null when another run holds the job lock.

-- the 7 days run on the server's clock (`updated_at`, set on every receipt or change), not on the device's `sent_at`: an offline
-- tablet's old sent_at, or a void sent late, is still looked at
create index pos_order_line_updated_idx on public.pos_order_line (tenant_id, updated_at) where sent_at is not null;

create function app.deplete_sale_line(p_line uuid, p_recipe uuid, p_day date) returns int
language plpgsql security definer set search_path = ''
as $$
declare
  l public.pos_order_line;
  n int;
begin
  select * into l from public.pos_order_line x where x.id = p_line;
  if exists (select 1 from public.recipe_line rl
             join public.ingredient i on i.tenant_id = rl.tenant_id and i.id = rl.ingredient_id
             where rl.tenant_id = l.tenant_id and rl.recipe_id = p_recipe
               and coalesce(coalesce(rl.yield_override_pct, i.default_yield_pct), 0) <= 0) then
    raise exception 'recipe % has a bought ingredient with no yield', p_recipe using errcode = '22023';
  end if;
  with need as (
    select coalesce(rl.ingredient_id, sr.produces_ingredient_id) as ingredient_id,
           case when rl.ingredient_id is not null
             then rl.qty_base * 100 / coalesce(rl.yield_override_pct, bi.default_yield_pct)
             else rl.qty_base end / coalesce(r.yield_qty, 1) * l.qty as q
    from public.recipe r
    join public.recipe_line rl on rl.tenant_id = r.tenant_id and rl.recipe_id = r.id
    left join public.ingredient bi on bi.tenant_id = rl.tenant_id and bi.id = rl.ingredient_id
    left join public.recipe sr on sr.tenant_id = rl.tenant_id and sr.id = rl.sub_recipe_id
    where r.tenant_id = l.tenant_id and r.id = p_recipe
    union all
    select e.ingredient_id, e.qty_delta * coalesce((m.value ->> 'qty')::numeric, 1) * l.qty
    from jsonb_array_elements(l.modifiers) m
    join public.modifier_option_effect e
      on e.tenant_id = l.tenant_id and e.option_id = (m.value ->> 'option_id')::uuid
  ), summed as (
    select s.ingredient_id, round(sum(s.q), 6) as q from need s group by s.ingredient_id having round(sum(s.q), 6) > 0
  ), ins as (
    insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                       business_date, source_type, source_id, source_line_id)
    select l.tenant_id, l.location_id, s.ingredient_id, 'sale', - s.q, c.cost,
           case when c.cost is not null then round(- s.q * c.cost * 100)::bigint end,
           l.sent_at, p_day, 'order_line', l.order_id, l.id
    from summed s
    join public.ingredient i on i.tenant_id = l.tenant_id and i.id = s.ingredient_id
    cross join lateral (select app.ingredient_cost(i.id, i.is_prepared, p_day) as cost) c
    on conflict (tenant_id, source_type, source_line_id, kind, ingredient_id) do nothing
    returning 1)
  select count(*) into n from ins;
  return n;
end
$$;

-- 'returned' or 'wasted' (what it did for a voided line), null when it wrote nothing.
create function app.void_sale_line(p_line uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  l public.pos_order_line;
  day date;
  waste uuid;
  total bigint;
begin
  select * into l from public.pos_order_line x where x.id = p_line;
  day := app.menu_business_day(l.tenant_id, l.location_id, l.void_at);
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id)
  select m.tenant_id, m.location_id, m.ingredient_id, 'sale_return', - m.qty_delta, m.unit_cost, - m.value,
         l.void_at, day, 'order_line', l.order_id, l.id
  from public.stock_movement m
  where m.tenant_id = l.tenant_id and m.source_type = 'order_line' and m.source_line_id = l.id and m.kind = 'sale'
  on conflict (tenant_id, source_type, source_line_id, kind, ingredient_id) do nothing;
  if not l.void_was_prepared then
    return 'returned';
  end if;
  insert into public.waste_entry (tenant_id, location_id, menu_item_id, qty, unit, reason_code, note, occurred_at, business_date,
                                  source, order_line_id)
  values (l.tenant_id, l.location_id, l.menu_item_id, l.qty, 'portion', l.void_reason_code, l.void_note, l.void_at, day,
          'void', l.id)
  returning id into waste;
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id)
  select m.tenant_id, m.location_id, m.ingredient_id, 'waste', m.qty_delta, m.unit_cost, m.value,
         l.void_at, day, 'waste', waste, waste
  from public.stock_movement m
  where m.tenant_id = l.tenant_id and m.source_type = 'order_line' and m.source_line_id = l.id and m.kind = 'sale';
  select sum(- m.value) into total
  from public.stock_movement m
  where m.tenant_id = l.tenant_id and m.source_type = 'order_line' and m.source_line_id = l.id and m.kind = 'sale';
  if total is not null then
    insert into public.waste_entry_cost (tenant_id, location_id, waste_entry_id, value) values (l.tenant_id, l.location_id, waste, total);
  end if;
  return 'wasted';
end
$$;

create function app.deplete_sales(p_batch int default 500, p_tenant uuid default null, p_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  cutoff constant timestamptz := coalesce(p_since, now() - interval '7 days');
  busy int := 0;
  t uuid;
  l record;
  sold int := 0;
  returned int := 0;
  wasted int := 0;
  none int := 0;
  none_ids uuid[] := '{}';
  failed uuid[] := '{}';
  c int;
  tried int;
  what text;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('tamal:sales_depletion', 0)) then
    return null;
  end if;
  for t in
    select tn.id from public.tenant tn
    where (p_tenant is null or tn.id = p_tenant) and exists (select 1 from public.pos_order_line x where x.tenant_id = tn.id and x.sent_at is not null and x.updated_at >= cutoff)
    order by tn.id
  loop
    -- the same key as app.inventory_lock; a tenant whose lock is held (an adjustment) waits for the next run, the others go on
    if not pg_try_advisory_xact_lock(hashtextextended('inventory:' || t::text, 0)) then
      busy := busy + 1;
      continue;
    end if;
    tried := 0;
    -- 1. lines to take from stock
    for l in
      select p.id, d.day, r.rid
      from public.pos_order_line p
      cross join lateral (select app.menu_business_day(p.tenant_id, p.location_id, p.sent_at) as day) d
      cross join lateral (select app.recipe_of_record(p.menu_item_id, null, d.day) as rid) r
      where p.tenant_id = t and p.sent_at is not null and p.updated_at >= cutoff and p.superseded_by is null
        and exists (select 1 from public.recipe rr where rr.tenant_id = p.tenant_id and rr.menu_item_id = p.menu_item_id)
        and (p.void_at is null or p.void_was_prepared)
        and not exists (select 1 from public.stock_movement m
                        where m.tenant_id = p.tenant_id and m.source_type = 'order_line' and m.source_line_id = p.id and m.kind = 'sale')
      order by p.sent_at, p.id
    loop
      if l.rid is null or not exists (select 1 from public.recipe_line rl where rl.tenant_id = t and rl.recipe_id = l.rid) then
        none := none + 1;
        if cardinality(none_ids) < 20 then none_ids := none_ids || l.id; end if;
        continue;
      end if;
      continue when tried >= p_batch;
      tried := tried + 1;
      begin
        c := app.deplete_sale_line(l.id, l.rid, l.day);
        sold := sold + (c > 0)::int;
      exception when others then
        failed := failed || l.id;
      end;
    end loop;
    -- 2. voided lines that were depleted
    for l in
      select p.id from public.pos_order_line p
      where p.tenant_id = t and p.sent_at is not null and p.updated_at >= cutoff and p.void_at is not null
        and exists (select 1 from public.stock_movement m
                    where m.tenant_id = p.tenant_id and m.source_type = 'order_line' and m.source_line_id = p.id and m.kind = 'sale')
        and case when p.void_was_prepared
              then not exists (select 1 from public.waste_entry w where w.tenant_id = p.tenant_id and w.order_line_id = p.id)
              else not exists (select 1 from public.stock_movement m
                               where m.tenant_id = p.tenant_id and m.source_type = 'order_line' and m.source_line_id = p.id
                                 and m.kind = 'sale_return') end
      order by p.void_at, p.id
      limit p_batch
    loop
      begin
        what := app.void_sale_line(l.id);
        returned := returned + (what in ('returned', 'wasted'))::int;
        wasted := wasted + (what = 'wasted')::int;
      exception when others then
        failed := failed || l.id;
      end;
    end loop;
  end loop;
  return jsonb_build_object('sold', sold, 'returned', returned - wasted, 'wasted', wasted, 'no_recipe', none,
                            'no_recipe_ids', to_jsonb(none_ids), 'failed_ids', to_jsonb(failed), 'busy_tenants', busy);
end
$$;

revoke all on function app.deplete_sale_line(uuid, uuid, date) from public, anon, authenticated, service_role;
revoke all on function app.void_sale_line(uuid) from public, anon, authenticated, service_role;
revoke all on function app.deplete_sales(int, uuid, timestamptz) from public, anon, authenticated;
grant execute on function app.deplete_sales(int, uuid, timestamptz) to service_role;
