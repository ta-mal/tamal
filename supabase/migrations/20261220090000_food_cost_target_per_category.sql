-- TM-1236: the food-cost target is per menu category, with an optional override per dish (contract v0.58.0).
--
-- The effective target of a dish = its own, else its menu category's, else the restaurant's
-- (`tenant.settings.target_food_cost_pct`, 32 when unset: app.food_cost_target). Clearing a level (null)
-- falls back to the next. Percent points, 0 to 100, as the tenant setting. Only the dish's own category
-- counts (a subcategory does not inherit from its parent).
--
-- 1. `menu_category.target_food_cost_pct` and `menu_item.target_food_cost_pct`: nullable.
-- 2. app.effective_food_cost_target(tenant, item) -> (target, source: dish | category | restaurant),
--    app.dish_food_cost_target / app.dish_breach_above (target, and target + the alert margin) for the readers.
-- 3. The readers use it per dish: app.dish_costs (over target, suggested price; gains `target_source`, so it is
--    dropped and created again), app.evaluate_cost_alerts and api.get_cost_alerts (margin breaches).
--    api.get_food_cost_pct keeps the restaurant's target: it is one figure for the whole period.
-- 4. The writes: app.update_menu_category and app.update_menu_item take the key (a null clears it). The bodies
--    are those of 20261212200000_menu_archive_locks.sql and 20261216100000_menu_item_min_price.sql with the
--    TM-1236 lines added; app.evaluate_cost_alerts and api.get_cost_alerts those of 20261214090000_dish_costing_api.sql
--    and app.dish_costs that of 20261216120000_dish_costs_uncategorized.sql, with only the target changed.

alter table public.menu_category add column target_food_cost_pct numeric(7, 4)
  constraint menu_category_target_food_cost_pct_range check (target_food_cost_pct between 0 and 100);
alter table public.menu_item add column target_food_cost_pct numeric(7, 4)
  constraint menu_item_target_food_cost_pct_range check (target_food_cost_pct between 0 and 100);
select app.tag('public.menu_category', 'unit=percent_points', array['target_food_cost_pct']);
select app.tag('public.menu_item', 'unit=percent_points', array['target_food_cost_pct']);

-- Invoker functions, like app.food_cost_target(uuid): RLS decides what the caller sees; service_role sees all.
create function app.effective_food_cost_target(p_tenant uuid, p_item uuid)
returns table (target numeric, source text)
language sql stable set search_path = ''
as $$
  select coalesce(i.target_food_cost_pct, c.target_food_cost_pct, app.food_cost_target(p_tenant)),
         case when i.target_food_cost_pct is not null then 'dish'
              when c.target_food_cost_pct is not null then 'category'
              else 'restaurant' end
  from (select 1) one
  left join public.menu_item i on i.tenant_id = p_tenant and i.id = p_item
  left join public.menu_category c on c.tenant_id = p_tenant and c.id = i.category_id
$$;

create function app.dish_food_cost_target(p_tenant uuid, p_item uuid) returns numeric
language sql stable set search_path = ''
as $$ select t.target from app.effective_food_cost_target(p_tenant, p_item) t $$;

create function app.dish_breach_above(p_tenant uuid, p_item uuid) returns numeric
language sql stable set search_path = ''
as $$ select app.dish_food_cost_target(p_tenant, p_item) + (select s.breach_pts from app.cost_alert_settings() s) $$;

revoke all on function app.effective_food_cost_target(uuid, uuid), app.dish_food_cost_target(uuid, uuid),
  app.dish_breach_above(uuid, uuid) from public, anon, service_role;
grant execute on function app.effective_food_cost_target(uuid, uuid), app.dish_food_cost_target(uuid, uuid),
  app.dish_breach_above(uuid, uuid) to authenticated, service_role;

-- The target a body sets: a string number from 0 to 100 (as the tenant setting) or null. 22023 with the field
-- in DETAIL when it is not one. Stored without trailing zeros. Only the definers below call it.
create function app.menu_food_cost_target(p_values jsonb) returns jsonb
language plpgsql immutable security definer set search_path = ''
as $$
declare
  v numeric;
begin
  if not p_values ? 'target_food_cost_pct' or jsonb_typeof(p_values -> 'target_food_cost_pct') = 'null' then
    return p_values;
  end if;
  if jsonb_typeof(p_values -> 'target_food_cost_pct') <> 'string'
     or (p_values ->> 'target_food_cost_pct') !~ '^[0-9]{1,3}(\.[0-9]{1,4})?$' then
    raise exception 'a percentage such as "32" is needed' using errcode = '22023', detail = 'target_food_cost_pct';
  end if;
  v := (p_values ->> 'target_food_cost_pct')::numeric;
  if v > 100 then
    raise exception 'a percentage from 0 to 100 is needed' using errcode = '22023', detail = 'target_food_cost_pct';
  end if;
  return p_values || jsonb_build_object('target_food_cost_pct', trim_scale(v)::text);
end
$$;
revoke all on function app.menu_food_cost_target(jsonb) from public, anon, authenticated, service_role;

-- app.dish_costs: the effective target per dish, and where it comes from.
drop function app.dish_costs(uuid, date, uuid);
create function app.dish_costs(p_loc uuid, p_on date, p_item uuid default null)
returns table (menu_item_id uuid, name text, category_id uuid, price bigint, price_net bigint, cost bigint,
               food_cost_pct numeric, margin bigint, target numeric, over_target boolean,
               suggested_price bigint, confidence text, recipe_id uuid, margin_after_card_fee bigint,
               target_source text)
language sql stable set search_path = ''
as $$
  with loc as (
    select l.tenant_id, app.card_fee_pct(l.tenant_id) as fee_pct from public.location l where l.id = p_loc
  ), r as (
    select m.id, m.name, m.category_id, pr.price_gross, pr.tax_rate,
           s.cost as snap_cost, s.price_net as snap_net, s.confidence::text as snap_confidence,
           app.recipe_of_record(m.id, null, p_on) as recipe_id
    from loc
    join public.menu_item m on m.tenant_id = loc.tenant_id and m.is_active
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
         tg.target, coalesce(p.pct > tg.target, false),
         case when p.pct > tg.target then app.suggested_price(p.cost_c, tg.target, p.tax_rate) end,
         case when p.cost_c is null then 'missing' else p.conf end, p.recipe_id,
         case when p.cost_c is not null
              then p.net - p.cost_c - round(p.price_gross * loc.fee_pct / 100 * app.card_fee_iva_factor())::bigint end,
         tg.source
  from p cross join loc cross join lateral app.effective_food_cost_target(loc.tenant_id, p.id) tg
$$;

revoke all on function app.dish_costs(uuid, date, uuid) from public, anon, service_role;
grant execute on function app.dish_costs(uuid, date, uuid) to authenticated;

-- The evaluator and the cost-alerts reader: a margin breach is above the dish's own target plus the alert margin.
create or replace function app.evaluate_cost_alerts(tenant uuid, on_date date, today date default null) returns int
language plpgsql set search_path = ''
as $$
declare
  k record;
  jumps int;
  breaches int;
begin
  if tenant is null or on_date is null then
    raise exception 'tenant and on_date are required' using errcode = '22023';
  end if;
  select * into k from app.cost_alert_settings();
  today := coalesce(today, app.tenant_today(tenant));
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
    where s.tenant_id = tenant and s.date = on_date and s.price_net > 0
      and 100.0 * s.cost / s.price_net > app.dish_breach_above(tenant, s.menu_item_id)
  ), episode as (
    -- first breaching day after the last snapshot within target (days without a snapshot or a
    -- price say nothing, so they neither end nor start an episode)
    select b.location_id, b.menu_item_id, (
             select min(s.date) from public.dish_cost_snapshot s
             where s.tenant_id = tenant and s.location_id = b.location_id and s.menu_item_id = b.menu_item_id
               and s.date <= on_date and s.price_net > 0 and s.date > coalesce((
                 select max(o.date) from public.dish_cost_snapshot o
                 where o.tenant_id = tenant and o.location_id = b.location_id and o.menu_item_id = b.menu_item_id
                   and o.date < on_date and o.price_net > 0 and 100.0 * o.cost / o.price_net <= app.dish_breach_above(tenant, o.menu_item_id)),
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
         round(100.0 * s.cost / s.price_net, 4), app.dish_breach_above(tenant, e.menu_item_id), s.confidence,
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
                                                       'food_cost', app.pct(b.fc), 'target', app.pct(app.dish_food_cost_target(app.current_tenant_id(), b.menu_item_id)))
                                    order by round(b.fc, 4) desc, m.name)
                   from worst b join public.menu_item m on m.id = b.menu_item_id
                   where b.fc > app.dish_breach_above(app.current_tenant_id(), b.menu_item_id)), '[]'),
         (select array_agg(distinct b.confidence) from worst b where b.fc > app.dish_breach_above(app.current_tenant_id(), b.menu_item_id))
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

-- The writes ------------------------------------------------------------------------------------------
create or replace function app.update_menu_category(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  cat public.menu_category;
  keys constant text[] := array['name', 'parent_id', 'sort_order', 'is_active', 'target_food_cost_pct'];
  key text;
  cur jsonb;
  was jsonb := '{}';
  now_is jsonb := '{}';
  parent uuid;
begin
  w := app.menu_writer();
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  -- one writer at a time changes the tree (two crossed moves could make a loop)
  if p_changes ?| array['parent_id', 'is_active'] then
  perform pg_advisory_xact_lock(hashtextextended('menu_category_tree:' || w.tenant_id::text, 0));
  end if;
  p_changes := app.menu_food_cost_target(p_changes);
  cat := app.menu_category_for_write(w.tenant_id, w.all_locations, w.location_ids, p_id);
  version := cat.version;
  if p_version is not null and p_version <> cat.version then
    outcome := 'stale';
    return;
  end if;
  if (p_changes ? 'name' and jsonb_typeof(p_changes -> 'name') is distinct from 'string')
     or (p_changes ? 'sort_order' and jsonb_typeof(p_changes -> 'sort_order') is distinct from 'number')
     or (p_changes ? 'is_active' and jsonb_typeof(p_changes -> 'is_active') is distinct from 'boolean')
     or (p_changes ? 'parent_id' and jsonb_typeof(p_changes -> 'parent_id') not in ('string', 'null')) then
    raise exception 'a field has the wrong type' using errcode = '22023';
  end if;

  cur := jsonb_build_object('name', cat.name, 'parent_id', cat.parent_id, 'sort_order', cat.sort_order,
                            'is_active', cat.is_active,
                            'target_food_cost_pct', trim_scale(cat.target_food_cost_pct)::text);
  foreach key in array keys loop
    if p_changes ? key and (cur -> key) is distinct from (p_changes -> key) then
      was := was || jsonb_build_object(key, cur -> key);
      now_is := now_is || jsonb_build_object(key, p_changes -> key);
    end if;
  end loop;
  if now_is = '{}' then
    outcome := 'same';
    return;
  end if;

  parent := case when now_is ? 'parent_id' then (now_is ->> 'parent_id')::uuid else cat.parent_id end;
  if now_is ? 'parent_id' and parent is not null then
    perform app.menu_check_parent(w.tenant_id, p_id, parent, cat.location_id);
  end if;
  if now_is ? 'is_active' then
    if (now_is ->> 'is_active')::boolean then
      if parent is not null and not exists (
           select 1 from public.menu_category pc
           where pc.tenant_id = w.tenant_id and pc.id = parent and pc.is_active) then
        raise exception 'the parent category is archived' using errcode = '22023', detail = 'is_active';
      end if;
    else
      -- #554: for update (not no key update), as the DELETE: an item created into it before now makes
      -- this wait, and the check below then sees the item
      perform 1 from public.menu_category c where c.tenant_id = w.tenant_id and c.id = p_id for update;
      perform app.menu_check_category_unused(w.tenant_id, p_id);
    end if;
  end if;

  update public.menu_category c set
    name = case when now_is ? 'name' then p_changes ->> 'name' else c.name end,
    parent_id = parent,
    sort_order = case when now_is ? 'sort_order' then (p_changes ->> 'sort_order')::int else c.sort_order end,
    is_active = case when now_is ? 'is_active' then (p_changes ->> 'is_active')::boolean else c.is_active end,
    target_food_cost_pct = case when now_is ? 'target_food_cost_pct' then (p_changes ->> 'target_food_cost_pct')::numeric
                                else c.target_food_cost_pct end
  where c.tenant_id = w.tenant_id and c.id = p_id
  returning c.version into version;
  perform app.api_audit('menu_category.updated', 'menu_category', p_id, was, now_is, p_request_id);
  outcome := 'changed';
end
$$;

create or replace function app.update_menu_item(
  p_item_id uuid, p_changes jsonb, p_location_id uuid, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  item public.menu_item;
  item_keys constant text[] := array['name', 'short_name', 'category_id', 'kind', 'sku', 'sort_order',
                                     'is_active', 'open_price', 'sold_by_weight', 'min_weight_kg',
                                     'min_price', -- #750
                                     'target_food_cost_pct', -- TM-1236
                                     'modifier_group_ids'];
  place_keys constant text[] := array['price', 'tax_rate', 'station_id', 'is_available'];
  places uuid[] := '{}';
  place uuid;
  key text;
  cur jsonb;
  was jsonb := '{}';
  now_is jsonb := '{}';
  was_at jsonb := '{}';
  now_at jsonb := '{}';
  one record;
  reactivating boolean;
begin
  w := app.menu_writer();
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (item_keys || place_keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;

  select * into item from public.menu_item i
  where i.tenant_id = w.tenant_id and i.id = p_item_id and i.kind <> 'modifier'
    and app.can_see_location(i.location_id)
    and (i.location_id is null or w.all_locations or coalesce(i.location_id = any (w.location_ids), false))
  for no key update;
  if not found then
    raise exception 'menu item % not found', p_item_id using errcode = 'P0002';
  end if;
  if p_changes ?| item_keys and item.location_id is null
     and not app.menu_covers_all(w.tenant_id, w.all_locations, w.location_ids) then
    raise exception 'menu item % is sold at locations outside the caller''s scope', p_item_id
      using errcode = '42501';
  end if;
  -- A location sent is checked whatever the body changes.
  if p_location_id is not null then
    if not app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, p_location_id) then
      raise exception 'menu item % not found at location %', p_item_id, p_location_id using errcode = 'P0002';
    end if;
    if item.location_id is not null and item.location_id <> p_location_id then
      raise exception 'menu item % is sold only at its own location', p_item_id
        using errcode = '22023', detail = 'location_id';
    end if;
  end if;
  if p_changes ?| place_keys then
    if p_location_id is not null then
      places := array[p_location_id];
    elsif item.location_id is not null then
      places := array[item.location_id];
    elsif app.menu_covers_all(w.tenant_id, w.all_locations, w.location_ids) then
      places := array(select l.id from public.location l where l.tenant_id = w.tenant_id order by l.id);
    else
      raise exception 'menu item % is sold at locations outside the caller''s scope', p_item_id
        using errcode = '42501';
    end if;
    if p_changes ->> 'station_id' is not null and cardinality(places) <> 1 then
      raise exception 'a station is at one location' using errcode = '22023', detail = 'station_id';
    end if;
  end if;

  version := item.version;
  if p_version is not null and p_version <> item.version then
    outcome := 'stale';
    return;
  end if;
  perform app.menu_check_values(p_changes);
  p_changes := app.menu_min_weight(p_changes);
  p_changes := app.menu_min_price(p_changes); -- #750
  p_changes := app.menu_food_cost_target(p_changes); -- TM-1236
  perform app.menu_check_refs(w.tenant_id, p_changes, places[1], item.location_id);
  -- #559: turned from archived to active
  reactivating := not item.is_active and coalesce(p_changes -> 'is_active' = 'true'::jsonb, false);

  cur := jsonb_build_object(
    'name', item.name, 'short_name', item.short_name, 'category_id', item.category_id,
    'kind', item.kind, 'sku', item.sku, 'sort_order', item.sort_order, 'is_active', item.is_active,
    'open_price', item.open_price, 'sold_by_weight', item.sold_by_weight,
    'min_weight_kg', trim_scale(item.min_weight_kg)::text,
    'min_price', item.min_price, -- #750
    'target_food_cost_pct', trim_scale(item.target_food_cost_pct)::text, -- TM-1236
    -- #559: a reactivation's list replaces every link, so its `before` names the archived ones too
    'modifier_group_ids',
    case when reactivating and p_changes ? 'modifier_group_ids' then
      (select coalesce(jsonb_agg(l.group_id order by l.sort_order, l.group_id), '[]')
       from public.menu_item_modifier_group l
       where l.tenant_id = w.tenant_id and l.menu_item_id = p_item_id)
    else app.menu_item_groups(w.tenant_id, p_item_id) end);
  foreach key in array item_keys loop
    if p_changes ? key and (cur -> key) is distinct from (p_changes -> key) then
      was := was || jsonb_build_object(key, cur -> key);
      now_is := now_is || jsonb_build_object(key, p_changes -> key);
    end if;
  end loop;
  foreach place in array places loop
    select * into one from app.menu_set_place(w.tenant_id, p_item_id, place, p_changes);
    if one.now_is <> '{}' then
      was_at := was_at || jsonb_build_object(place::text, one.was);
      now_at := now_at || jsonb_build_object(place::text, one.now_is);
    end if;
  end loop;
  if reactivating then
    perform app.menu_check_reactivation(w.tenant_id, p_item_id, item.category_id, p_changes);
  end if;
  if was_at <> '{}' then
    was := was || jsonb_build_object('at', was_at);
    now_is := now_is || jsonb_build_object('at', now_at);
  end if;
  if now_is = '{}' then
    outcome := 'same';
    return;
  end if;

  if reactivating and now_is ? 'modifier_group_ids' then
    -- #559: the list sent is the whole list: a link to a group not in it goes, an archived one included
    delete from public.menu_item_modifier_group l
    where l.tenant_id = w.tenant_id and l.menu_item_id = p_item_id
      and not (l.group_id = any (array(select g::uuid
                                       from jsonb_array_elements_text(p_changes -> 'modifier_group_ids') g)));
  end if;
  if now_is ? 'modifier_group_ids' then
    perform app.menu_set_groups(w.tenant_id, p_item_id, p_changes -> 'modifier_group_ids');
  end if;
  -- Always, so the version moves with any change of the item, a price included.
  update public.menu_item i set
    name = case when now_is ? 'name' then p_changes ->> 'name' else i.name end,
    short_name = case when now_is ? 'short_name' then p_changes ->> 'short_name' else i.short_name end,
    category_id = case when now_is ? 'category_id' then (p_changes ->> 'category_id')::uuid else i.category_id end,
    kind = case when now_is ? 'kind' then (p_changes ->> 'kind')::app.menu_item_kind else i.kind end,
    sku = case when now_is ? 'sku' then p_changes ->> 'sku' else i.sku end,
    sort_order = case when now_is ? 'sort_order' then (p_changes ->> 'sort_order')::int else i.sort_order end,
    is_active = case when now_is ? 'is_active' then (p_changes ->> 'is_active')::boolean else i.is_active end,
    open_price = case when now_is ? 'open_price' then (p_changes ->> 'open_price')::boolean else i.open_price end,
    sold_by_weight = case when now_is ? 'sold_by_weight' then (p_changes ->> 'sold_by_weight')::boolean
                          else i.sold_by_weight end,
    min_weight_kg = case when now_is ? 'min_weight_kg' then (p_changes ->> 'min_weight_kg')::numeric
                         else i.min_weight_kg end,
    min_price = case when now_is ? 'min_price' then (p_changes ->> 'min_price')::bigint
                     else i.min_price end, -- #750
    target_food_cost_pct = case when now_is ? 'target_food_cost_pct' then (p_changes ->> 'target_food_cost_pct')::numeric
                                else i.target_food_cost_pct end -- TM-1236
  where i.tenant_id = w.tenant_id and i.id = p_item_id
  returning i.version into version;
  perform app.api_audit('menu_item.updated', 'menu_item', p_item_id, was, now_is, p_request_id);
  outcome := 'changed';
end
$$;
