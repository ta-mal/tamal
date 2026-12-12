-- TM-188: what a dish costs, read by the API (GET /v1/costing/dishes and /dishes/{menu_item_id}), and
-- the food cost target each restaurant sets.
--
-- 1. app.food_cost_target(tenant): the tenant's `target_food_cost_pct` setting (TM-305), 32 when it
--    never saved one. It replaces the fixed 32 of app.food_cost_target(); the readers that used that
--    (api.get_food_cost_pct, api.get_cost_alerts) and the alert evaluator (app.evaluate_cost_alerts)
--    are re-created below with the tenant's target, otherwise unchanged. The no-argument function is
--    dropped: nothing calls it any more. Like the other cost reads it runs as the caller (RLS decides
--    which tenant row it can see; service_role sees all).
-- 2. app.price_step_cents(): THE place of the "friendly number" a suggested price is rounded up to
--    ($5). Change that one function to change the step.
-- 3. app.dish_costs(location, day, item): one row per active dish with a menu price at the location
--    on the day. Cost, net price and confidence come from dish_cost_snapshot for that day; a dish
--    with a recipe and no snapshot row is costed on the spot with the engine's own functions
--    (app.recipe_of_record, app.recipe_cost, app.menu_price_row: same formulas, nothing is written,
--    nothing is recomputed in Python). No recipe, or a line without a price (the engine writes no
--    snapshot then either): confidence `missing`, cost, margin and food cost null, never 0, never
--    over target and no suggested price. A dish is over target when its food cost % (4 decimals) is
--    above the target; only then does it get a suggested price: cost / target x (1 + its IVA rate),
--    rounded UP to the step (app.suggested_price).
-- 4. app.dish_cost_components(item, day): the lines of the dish's recipe in effect that day with
--    their cost per portion and share of the dish's cost (the contract's CostComponent).
--
-- All invoker functions, like app.ingredient_cost (TM-181): the API runs them as the caller, so row
-- level security empties the prices and recipes for a role without `costing.read`, and another
-- tenant's dish is not there at all. The routes also check the permission and answer 403.

create function app.food_cost_target(p_tenant uuid) returns numeric
language sql stable set search_path = ''
as $$
  select coalesce((select (t.settings ->> 'target_food_cost_pct')::numeric from public.tenant t where t.id = p_tenant), 32.0)
$$;

create function app.price_step_cents() returns bigint
language sql immutable set search_path = ''
as $$ select 500::bigint $$;  -- a suggested price is a multiple of $5, in centavos

-- cost in centavos, target in percent points, tax_rate a fraction (0.16): the price with IVA at which
-- the dish costs exactly `target` % of its net price, rounded up to the step. Null without a target.
create function app.suggested_price(p_cost bigint, p_target numeric, p_tax_rate numeric) returns bigint
language sql immutable set search_path = ''
as $$
  select case when p_target > 0 then
    (ceil(p_cost * 100 * (1 + p_tax_rate) / (p_target * app.price_step_cents())) * app.price_step_cents())::bigint
  end
$$;

-- The engine's cost of a recipe on a day, for a dish with no snapshot: no row when a line has no
-- price or the recipe nests too deep (the cases in which the engine writes no snapshot either).
create function app.dish_cost_live(p_recipe uuid, p_on date) returns table (live_cost bigint, live_firm boolean)
language plpgsql stable strict set search_path = ''
as $$
declare
  c record;
begin
  select * into c from app.recipe_cost(p_recipe, p_on);
  if c.complete then
    live_cost := round(c.cost)::bigint;
    live_firm := c.firm;
    return next;
  end if;
exception when sqlstate '54001' then
  return;
end
$$;

create function app.dish_costs(p_loc uuid, p_on date, p_item uuid default null)
returns table (menu_item_id uuid, name text, category_id uuid, price bigint, price_net bigint, cost bigint,
               food_cost_pct numeric, margin bigint, target numeric, over_target boolean,
               suggested_price bigint, confidence text, recipe_id uuid)
language sql stable set search_path = ''
as $$
  with loc as (
    select l.tenant_id, app.food_cost_target(l.tenant_id) as target from public.location l where l.id = p_loc
  ), r as (
    select m.id, m.name, m.category_id, pr.price_gross, pr.tax_rate,
           s.cost as snap_cost, s.price_net as snap_net, s.confidence::text as snap_confidence,
           app.recipe_of_record(m.id, null, p_on) as recipe_id
    from loc
    -- shortcut: a dish with no category is left out (the contract's DishCost.category_id is not null and
    -- the importer can make such dishes); lift it when the contract allows a null category.
    join public.menu_item m on m.tenant_id = loc.tenant_id and m.is_active and m.category_id is not null
                           and (p_item is null or m.id = p_item)
    cross join lateral app.menu_price_row(m.id, p_loc, p_on) pr
    left join public.dish_cost_snapshot s
      on s.tenant_id = m.tenant_id and s.menu_item_id = m.id and s.location_id = p_loc and s.date = p_on
  ), c as (
    select r.*, coalesce(r.snap_net, r.price_gross - round(r.price_gross * r.tax_rate / (1 + r.tax_rate))::bigint) as net,
           coalesce(r.snap_cost, lv.live_cost) as cost_c,
           coalesce(r.snap_confidence, case when lv.live_cost is null then 'missing'
                                            when lv.live_firm then 'confirmed' else 'estimated' end) as conf
    from r
    -- strict: with no snapshot cost and a recipe the engine's cost is read; otherwise no call
    left join lateral app.dish_cost_live(case when r.snap_cost is null then r.recipe_id end, p_on) lv on true
  ), p as (
    select c.*, -- numeric(7,4) in the contract: a near-free dish (cost over ~10x its net price) has no food cost %,
    -- as the engine's snapshot rule
    case when c.net > 0 and c.cost_c is not null and round(100.0 * c.cost_c / c.net, 4) < 1000
         then round(100.0 * c.cost_c / c.net, 4) end as pct
    from c
  )
  select p.id, p.name, p.category_id, p.price_gross, p.net, p.cost_c, p.pct,
         case when p.cost_c is not null then p.net - p.cost_c end,
         loc.target, coalesce(p.pct > loc.target, false),
         case when p.pct > loc.target then app.suggested_price(p.cost_c, loc.target, p.tax_rate) end,
         case when p.cost_c is null then 'missing' else p.conf end, p.recipe_id
  from p cross join loc
$$;

create function app.dish_cost_components(p_item uuid, p_on date)
returns table (ingredient_id uuid, name text, qty_base numeric, base_unit text, unit_cost numeric, cost bigint,
               share_pct numeric, price_changed_on date, is_prepared boolean)
language sql stable set search_path = ''
as $$
  with r as (
    select x.id, coalesce(rc.yield_qty, 1) as portions
    from (select app.recipe_of_record(p_item, null, p_on) as id) x
    left join public.recipe rc on rc.id = x.id
  ), l as (
    select li.id as ingredient_id, li.name, rl.qty_base, li.base_unit::text as base_unit, li.is_prepared,
           app.ingredient_cost(li.id, li.is_prepared, p_on) as unit_cost,
           -- centavos per portion, unrounded: a bought line at its price of record and yield, a
           -- sub-recipe line at its recipe of record's cost per unit (the engine's formulas)
           case when rl.sub_recipe_id is not null then
                  (select rl.qty_base * sc.cost from app.recipe_cost(app.recipe_of_record(null, li.id, p_on), p_on) sc
                   where app.recipe_of_record(null, li.id, p_on) is not null and sc.complete)
                else rl.qty_base * pr.unit_price_net * 10000 / nullif(coalesce(rl.yield_override_pct, li.default_yield_pct), 0)
           end / r.portions as raw,
           case when not li.is_prepared and exists (select 1 from public.ingredient_price q
                                                    where q.ingredient_id = li.id and q.effective_from < pr.effective_from)
                then pr.effective_from end as changed_on
    from r
    join public.recipe_line rl on rl.recipe_id = r.id
    left join public.recipe sr on sr.id = rl.sub_recipe_id
    join public.ingredient li on li.id = coalesce(rl.ingredient_id, sr.produces_ingredient_id)
    left join lateral app.price_of_record(li.id, p_on) pr on not li.is_prepared
  )
  select l.ingredient_id, l.name, l.qty_base, l.base_unit, l.unit_cost, round(l.raw)::bigint,
         -- a share only when every line is priced: the dish's cost is then the sum
         case when bool_and(l.raw is not null) over () and sum(l.raw) over () > 0
              then round(100 * l.raw / sum(l.raw) over (), 4) end,
         l.changed_on, l.is_prepared
  from l
  order by l.raw desc nulls first, l.name
$$;

revoke all on function app.food_cost_target(uuid), app.price_step_cents(), app.suggested_price(bigint, numeric, numeric),
  app.dish_cost_live(uuid, date), app.dish_costs(uuid, date, uuid), app.dish_cost_components(uuid, date)
  from public, anon, service_role;
-- the API runs the reads as the caller; the evaluator (service_role) needs only the target
grant execute on function app.food_cost_target(uuid) to authenticated, service_role;
grant execute on function app.price_step_cents(), app.suggested_price(bigint, numeric, numeric),
  app.dish_cost_live(uuid, date), app.dish_costs(uuid, date, uuid), app.dish_cost_components(uuid, date)
  to authenticated;

-- The readers and the evaluator, with the tenant's target (the bodies of 20261210130000_sales_held_no_data.sql,
-- 20261203200000_read_rpcs_require_role.sql and 20261203090000_erp_tables.sql; only the target changes).
create or replace function app.evaluate_cost_alerts(tenant uuid, on_date date, today date default null) returns int
language plpgsql set search_path = ''
as $$
declare
  k record;
  breach_above numeric;
  jumps int;
  breaches int;
begin
  if tenant is null or on_date is null then
    raise exception 'tenant and on_date are required' using errcode = '22023';
  end if;
  select * into k from app.cost_alert_settings();
  today := coalesce(today, app.tenant_today(tenant));
  breach_above := app.food_cost_target(tenant) + k.breach_pts;
  -- one evaluation per tenant at a time
  perform pg_advisory_xact_lock(hashtextextended('cost_alerts:' || tenant::text, 0));

  with top_spend as (
    select s.ingredient_id from app.ingredient_spend(tenant, on_date - (k.ranking_days - 1), on_date) s
    where s.spend > 0
    order by s.spend desc, s.ingredient_id
    limit k.top_ingredients
  )
  insert into public.alert (tenant_id, kind, ingredient_id, as_of, value, threshold,
                            old_unit_price, new_unit_price, avg_unit_price, urgent)
  select tenant, 'price_increase', j.ingredient_id, j.started, round(j.change_pct, 4), j.threshold_pct,
         j.old_unit_price, j.new_unit_price, j.avg_unit_price,
         100 * (j.new_unit_price - j.old_unit_price) >= k.jump_vs_last_pct * j.old_unit_price
           and j.started > today - k.fresh_days
           and j.ingredient_id in (select t.ingredient_id from top_spend t)
  from app.price_jumps(tenant, on_date - (k.fresh_days - 1), on_date) j
  on conflict (tenant_id, ingredient_id, as_of) where kind = 'price_increase' do nothing;
  get diagnostics jumps = row_count;

  with breach as (
    select s.location_id, s.menu_item_id
    from public.dish_cost_snapshot s
    where s.tenant_id = tenant and s.date = on_date and s.price_net > 0 and 100.0 * s.cost / s.price_net > breach_above
  ), episode as (
    -- first breaching day after the last snapshot within target (days without a snapshot or a
    -- price say nothing, so they neither end nor start an episode)
    select b.location_id, b.menu_item_id, (
             select min(s.date) from public.dish_cost_snapshot s
             where s.tenant_id = tenant and s.location_id = b.location_id and s.menu_item_id = b.menu_item_id
               and s.date <= on_date and s.price_net > 0 and s.date > coalesce((
                 select max(o.date) from public.dish_cost_snapshot o
                 where o.tenant_id = tenant and o.location_id = b.location_id and o.menu_item_id = b.menu_item_id
                   and o.date < on_date and o.price_net > 0 and 100.0 * o.cost / o.price_net <= breach_above),
                 '-infinity'::date)) as started
    from breach b
  ), top_dish as (
    select x.location_id, x.menu_item_id from (
      select v.location_id, v.menu_item_id,
             row_number() over (partition by v.location_id order by sum(v.net) desc, v.menu_item_id) as n
      from app.v_item_sales_daily v
      where v.tenant_id = tenant and v.business_date between on_date - (k.ranking_days - 1) and on_date
      group by v.location_id, v.menu_item_id
    ) x where x.n <= k.top_dishes
  ), head as (
    -- the breach is the episode, across all its alert rows of any status. A late recompute can
    -- merge two episodes into one; only the earliest row is the episode's (F2), and an owner's
    -- acknowledge or dismiss on it leaves the whole episode as it is
    select distinct on (a.location_id, a.menu_item_id) a.id, a.status, a.location_id, a.menu_item_id, a.as_of,
           a.urgent, a.awaits_confirmation, a.evaluated_on, e.started
    from episode e
    join public.alert a
      on a.tenant_id = tenant and a.kind = 'margin_breach'
     and a.location_id = e.location_id and a.menu_item_id = e.menu_item_id
     and a.as_of between e.started and on_date
    order by a.location_id, a.menu_item_id, a.as_of
  ), next_state as (
    -- the open head of a breach still on (the episode only holds snapshots over the limit, so a
    -- breach that ended is left as it is) takes the confidence and the food cost of the on_date
    -- snapshot together (a late CFDI can move them either way). Its urgency moves by R1-R4:
    -- - another row of the episode already used its chance (it is urgent, or it no longer waits:
    --   a later row stops waiting only once the head does, below): the head stops waiting and is
    --   never urgent (F1, one urgency per breach, R4).
    -- - unconfirmed snapshot: not urgent (R1); a waiting row keeps waiting, a row that is not
    --   waiting is never set waiting again (R4).
    -- - confirmed snapshot on a fresh day of a waiting row: its one chance (R2, R4). It stops
    --   waiting, top 10 or not, and is urgent only if in the top 10 that day.
    -- - otherwise urgent stays as it is: a row that lost urgency, never had it or already used its
    --   chance cannot gain it; a catch-up over old days confirms the tag but leaves a waiting row
    --   waiting for a fresh day.
    -- A rerun of a day older than the last one applied to the row (a range rerun) leaves it as it
    -- is: an older day never undoes the state a later day set.
    select a.id, s.confidence, round(100.0 * s.cost / s.price_net, 4) as value,
           case when s.confidence <> 'confirmed' or u.spent then false
                when a.awaits_confirmation and on_date > today - k.fresh_days
                  then exists (select 1 from top_dish t where t.location_id = a.location_id and t.menu_item_id = a.menu_item_id)
                else a.urgent end as urgent,
           a.awaits_confirmation and not u.spent
             and not (s.confidence = 'confirmed' and on_date > today - k.fresh_days) as awaits_confirmation
    from head a
    join public.dish_cost_snapshot s
      on s.tenant_id = tenant and s.location_id = a.location_id and s.menu_item_id = a.menu_item_id and s.date = on_date
    cross join lateral (
      select a.awaits_confirmation and exists (
               select 1 from public.alert o
               where o.tenant_id = tenant and o.kind = 'margin_breach' and o.location_id = a.location_id
                 and o.menu_item_id = a.menu_item_id and o.as_of between a.started and on_date and o.id <> a.id
                 and (o.urgent or not o.awaits_confirmation)) as spent
    ) u
    where a.status = 'open' and (a.evaluated_on is null or a.evaluated_on <= on_date)
  ), refreshed as (
    -- only rows that change: an identical rerun of the same day writes nothing and bumps no version
    update public.alert a
    set confidence = n.confidence, value = n.value, urgent = n.urgent, awaits_confirmation = n.awaits_confirmation,
        evaluated_on = on_date
    from next_state n
    where a.id = n.id
      and (a.confidence, a.value, a.urgent, a.awaits_confirmation, a.evaluated_on)
          is distinct from (n.confidence, n.value, n.urgent, n.awaits_confirmation, on_date)
    returning 1
  ), merged as (
    -- F3: the episode's later open rows are never refreshed or granted. They keep waiting while
    -- the head waits (so the head can tell a row that used its chance from one that only follows
    -- it), and stop waiting for good once the head no longer waits or is no longer open. Their
    -- value and confidence stay as they were last refreshed, and their status is left alone: the
    -- weekly report (MR-37) and the same-day sender must dedupe margin_breach alerts by episode,
    -- or take the episode's earliest row.
    update public.alert o
    set awaits_confirmation = false
    from head h
    left join next_state n on n.id = h.id
    where o.tenant_id = tenant and o.kind = 'margin_breach' and o.status = 'open' and o.awaits_confirmation
      and o.location_id = h.location_id and o.menu_item_id = h.menu_item_id
      and o.as_of > h.as_of and o.as_of <= on_date
      and (h.status <> 'open' or not coalesce(n.awaits_confirmation, h.awaits_confirmation))
    returning 1
  )
  insert into public.alert (tenant_id, location_id, kind, menu_item_id, as_of, value, threshold, confidence, urgent, awaits_confirmation,
                            evaluated_on)
  -- as_of is the start of the episode; value and confidence come from the on_date snapshot
  select tenant, e.location_id, 'margin_breach', e.menu_item_id, e.started,
         round(100.0 * s.cost / s.price_net, 4), breach_above, s.confidence,
         -- urgent at insert needs all four: a new breach, started within fresh_days of on_date (R3:
         -- an existing problem goes to the weekly report), a confirmed on_date cost (R1), a fresh
         -- on_date and a top-10 dish
         e.started > on_date - k.fresh_days
           and s.confidence = 'confirmed'
           and on_date > today - k.fresh_days
           and exists (select 1 from top_dish t where t.location_id = e.location_id and t.menu_item_id = e.menu_item_id),
         -- a new breach recorded on an unconfirmed cost on a fresh day waits for its one chance (R2);
         -- an existing one or one first recorded on a stale day (a catch-up) never waits (R3), nor
         -- does one recorded confirmed (its chance is this insert, R4)
         e.started > on_date - k.fresh_days and s.confidence <> 'confirmed' and on_date > today - k.fresh_days,
         on_date
  from episode e
  join public.dish_cost_snapshot s
    on s.tenant_id = tenant and s.location_id = e.location_id and s.menu_item_id = e.menu_item_id and s.date = on_date
  -- a breach already alerted in this episode (even under an earlier start, before a recompute
  -- moved it) is not alerted again
  where not exists (select 1 from public.alert a
                    where a.tenant_id = tenant and a.kind = 'margin_breach' and a.location_id = e.location_id
                      and a.menu_item_id = e.menu_item_id and a.as_of between e.started and on_date)
  on conflict (tenant_id, location_id, menu_item_id, as_of) where kind = 'margin_breach' do nothing;
  get diagnostics breaches = row_count;

  return jumps + breaches;
end
$$;

create or replace function api.get_food_cost_pct(period jsonb, location_id uuid default null, group_by text default 'none')
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  r date[];
  x record;
  s record;
  categories jsonb := '[]';
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read', 'costing.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  if group_by is null or group_by not in ('none', 'category') then
    raise exception 'group_by must be none or category' using errcode = '22023';
  end if;
  r := app.resolve_period(period, app.business_today(location_id));

  select sum(c.units * c.cost) filter (where c.cost is not null) as cost,
         sum(c.net) filter (where c.cost is not null) as covered_net,
         round(sum(c.net_ex_iva) filter (where c.cost is not null)) as covered_ex_iva,
         sum(c.net) as total_net,
         array_agg(distinct c.confidence) filter (where c.confidence is not null) as levels
  into x
  from app.item_cost_rows(locs, r[1], r[2]) c;
  if coalesce(x.covered_ex_iva, 0) <= 0 then
    return app.sales_no_data(locs, r[1], r[2], 'No costed dish sales for the period');
  end if;

  if group_by = 'category' then
    select coalesce(jsonb_agg(jsonb_build_object('category', g.name, 'food_cost', app.pct(g.fc))
                              order by g.total_net desc, g.name), '[]')
    into categories
    from (
      select coalesce(mc.name, 'Sin categoría') as name, sum(c.net) as total_net,
             100 * sum(c.units * c.cost) filter (where c.cost is not null)
               / nullif(round(sum(c.net_ex_iva) filter (where c.cost is not null)), 0) as fc
      from app.item_cost_rows(locs, r[1], r[2]) c
      join public.menu_item m on m.id = c.menu_item_id
      left join public.menu_category mc on mc.id = m.category_id
      group by coalesce(mc.name, 'Sin categoría')
    ) g
    where g.fc is not null;
  end if;

  flags := flags || app.confidence_flag(x.levels);
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;

  return app.rpc_ok(
    jsonb_build_object(
      'theoretical', app.pct(100 * x.cost / x.covered_ex_iva),
      'target', app.pct(app.food_cost_target(app.current_tenant_id())),
      'coverage', app.pct(100.0 * x.covered_net / x.total_net),
      'by_category', categories),
    locs, flags, 100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

create or replace function api.get_cost_alerts(since jsonb default '"last_7d"', location_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  today date;
  r date[];
  w_to date;
  moves jsonb;
  breaches jsonb;
  suggestions jsonb;
  levels app.cost_confidence[];
  flags jsonb := '[]';
  breach_above numeric := app.food_cost_target(app.current_tenant_id()) + (select s.breach_pts from app.cost_alert_settings() s);
begin
  forbidden := app.read_forbidden(array['alerts.read', 'costing.read', 'inventory.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  today := app.business_today(location_id);
  r := app.resolve_period(coalesce(since, '"last_7d"'), today);
  if r[1] > today then
    raise exception 'since must start on or before today' using errcode = '22023';
  end if;
  w_to := today;

  select coalesce(jsonb_agg(jsonb_build_object(
           'ingredient', m.name,
           'change', app.pct(m.change_pct, true),
           'new_unit_price', jsonb_build_object('raw', trim_scale(m.new_price), 'base_unit', m.base_unit,
                                                'text', app.price_text(m.new_price, m.base_unit)))
         order by m.started, m.name), '[]')
  into moves
  from (
    select i.name, i.base_unit, cur.unit_price_net as new_price, j.started,
           100 * (cur.unit_price_net - coalesce(nullif(pre.unit_price_net, 0), j.first_old))
             / coalesce(nullif(pre.unit_price_net, 0), j.first_old) as change_pct
    from (select x.ingredient_id, max(x.started) as started,
                 (array_agg(x.old_unit_price order by x.started))[1] as first_old
          from app.price_jumps((select app.current_tenant_id()), r[1], w_to) x
          group by x.ingredient_id) j
    join public.ingredient i on i.id = j.ingredient_id
    cross join lateral app.price_of_record(j.ingredient_id, w_to) cur
    left join lateral app.price_of_record(j.ingredient_id, r[1] - 1) pre on true
    where cur.unit_price_net > 0
  ) m
  where abs(m.change_pct) >= (select s.jump_vs_avg_pct from app.cost_alert_settings() s);

  with latest as (
    select distinct on (s.menu_item_id, s.location_id) s.menu_item_id, s.cost, s.price_net, s.confidence
    from public.dish_cost_snapshot s
    where s.location_id = any (locs) and s.date between r[1] and w_to and s.price_net > 0
    order by s.menu_item_id, s.location_id, s.date desc
  ), worst as (
    select distinct on (l.menu_item_id) l.menu_item_id, 100.0 * l.cost / l.price_net as fc, l.confidence
    from latest l order by l.menu_item_id, 100.0 * l.cost / l.price_net desc
  )
  select coalesce((select jsonb_agg(jsonb_build_object('menu_item_id', b.menu_item_id, 'name', m.name,
                                                       'food_cost', app.pct(b.fc), 'target', app.pct(app.food_cost_target(app.current_tenant_id())))
                                    order by round(b.fc, 4) desc, m.name)
                   from worst b join public.menu_item m on m.id = b.menu_item_id
                   where b.fc > breach_above), '[]'),
         (select array_agg(distinct b.confidence) from worst b where b.fc > breach_above)
  into breaches, levels;

  select coalesce(jsonb_agg(jsonb_build_object(
           'menu_item_id', x.item_id,
           'name', coalesce(x.item_name, nullif(btrim(x.subject), ''), x.rule),
           'current_price', case when x.price is not null then app.money(x.price) end,
           'suggested_price', app.money(x.suggested_price))
         order by x.created_at, x.id), '[]')
  into suggestions
  from (
    select ps.id, ps.subject, ps.rule, ps.suggested_price, ps.created_at, m.id as item_id, m.name as item_name,
           case when m.id is not null and ps.loc is not null then app.menu_price_on(m.id, ps.loc, today) end as price
    from (select p.*, coalesce(p.location_id, get_cost_alerts.location_id) as loc from public.price_suggestion p) ps
    left join public.menu_item m
      on m.id = app.subject_item(ps.subject, case when ps.loc is not null then array[ps.loc] else locs end, today)
    where (ps.location_id = any (locs) or ps.location_id is null)
      and (ps.status is null or ps.status in ('open', 'pending'))
      and ps.suggested_price is not null
  ) x;

  if breaches <> '[]' then
    flags := flags || app.confidence_flag(levels);
  end if;
  return app.rpc_ok(
    jsonb_build_object('price_moves', moves, 'breaches', breaches, 'suggestions', suggestions),
    locs, flags, null, array[r[1], w_to]);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- Nothing calls the fixed target any more.
drop function app.food_cost_target();
