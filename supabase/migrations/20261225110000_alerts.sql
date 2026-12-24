-- TM-212: the four alerts of the Alertas screen (docs/tamal/03-api-contract.md section 6).
--
-- app.alert_problems(tenant) says what is wrong now, and app.refresh_alerts() makes public.alert match it inside the request that
-- reads the alerts (GET /v1/alerts, the dashboard): no job, no trigger on a sale. One row per problem, updated while it lasts.
--   * A row whose problem ended is `resolved` and never used again: if it happens again it is a new, open row.
--   * A seen row (`acknowledged`) is open again only when `value` passes `threshold`, the value it had when it was seen.
--   * What a row points at may be deleted (an undone count or import): its alert goes with it.
-- The rows of app.evaluate_cost_alerts (the earlier plan: 15 % either way, one a day) keep their shape and have no `data`. The two
-- never see each other's rows, and the API reads only the ones with `data`.

alter table public.alert
  add column data jsonb,
  drop constraint alert_shape,
  drop constraint alert_tenant_id_stock_count_id_fkey,
  drop constraint alert_tenant_id_ingredient_id_fkey,
  drop constraint alert_tenant_id_menu_item_id_fkey,
  add foreign key (tenant_id, stock_count_id) references public.stock_count (tenant_id, id) on delete cascade,
  add foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete cascade,
  add foreign key (tenant_id, menu_item_id) references public.menu_item (tenant_id, id) on delete cascade,
  add constraint alert_shape check (coalesce(
    value is not null and case when data is null then
      -- the earlier plan's, as they were
      as_of is not null and threshold is not null and (
        (kind = 'price_increase' and ingredient_id is not null and menu_item_id is null and location_id is null and stock_count_id is null
          and old_unit_price > 0 and new_unit_price > 0 and avg_unit_price > 0)
        or (old_unit_price is null and new_unit_price is null and avg_unit_price is null and location_id is not null and (
          (kind = 'margin_breach' and menu_item_id is not null and ingredient_id is null and stock_count_id is null and confidence is not null)
          or (kind = 'low_stock' and ingredient_id is not null and menu_item_id is null and stock_count_id is null)
          or (kind = 'inventory_variance' and stock_count_id is not null and menu_item_id is null and ingredient_id is null))))
    else
      jsonb_typeof(data) = 'object' and as_of is null and num_nonnulls(ingredient_id, menu_item_id, stock_count_id) = 1
      and (status = 'acknowledged') = (threshold is not null)
      and case kind when 'price_increase' then ingredient_id is not null and location_id is null
                    when 'low_stock' then ingredient_id is not null and location_id is not null
                    when 'margin_breach' then menu_item_id is not null and location_id is not null
                    when 'inventory_variance' then stock_count_id is not null and location_id is not null end
    end, false));

-- one alert per problem
create unique index alert_live_key on public.alert (tenant_id, kind, location_id, (coalesce(ingredient_id, menu_item_id, stock_count_id)))
  nulls not distinct where data is not null and status <> 'resolved';

comment on column public.alert.data is
  'TM-212: the figures of the alert, by kind (03-api-contract.md section 6). Null: a row of app.evaluate_cost_alerts, which the API does not show';
comment on column public.alert.value is
  'With `data`: how bad it is, higher is worse, rounded as people read it (price_increase: pesos per kg, L or piece; margin_breach: minus the margin %; '
  'low_stock: 1 when nothing is left; inventory_variance: 0). Without: percent points, the price change that fired on as_of (price_jump) '
  'or the food cost (margin_breach) of the snapshot that set confidence';
comment on column public.alert.threshold is
  'With `data`: the `value` it had when it was seen (null while it is not); above it the alert is open again. Without: percent points, the threshold that fired';

-- written once: until then a read that finds another one at work waits, for an empty list would say that all is well
alter table public.tenant add column alerts_read_at timestamptz;
comment on column public.tenant.alerts_read_at is 'TM-212: when its alerts were first worked out; null: never, so having none says nothing';

-- Prices that rose ------------------------------------------------------------------------------------
-- Today's cost against the one before it, by the day each began (corrected twice in a day, only the last one counts). A rise is 20 %
-- or more, the ratio rounded to four decimals because a cost is (0.666667 to 0.8 is 20 %). It lasts until the cost is less than 20 %
-- over what it was before; another rise of 20 % meanwhile is the same problem, told against the newer cost.
-- shortcut: a price with an effective_to and nothing after it counts as still in force; nothing in Tamal writes one.
create function app.price_rises(p_tenant uuid, p_day date)
returns table (ingredient_id uuid, since date, old_price numeric, new_price numeric)
language plpgsql stable set search_path = '' as $$
declare
  p record;
  was numeric;
begin
  for p in
    select x.*, lead(x.ingredient) over (order by x.ingredient, x.day) is distinct from x.ingredient as last_one
    from (
      select distinct on (ip.ingredient_id, ip.effective_from) ip.ingredient_id as ingredient, ip.effective_from as day, ip.unit_price_net as price
      from public.ingredient i
      join public.ingredient_price ip on ip.tenant_id = i.tenant_id and ip.ingredient_id = i.id
      where i.tenant_id = p_tenant and i.is_active and not i.is_prepared and ip.effective_from <= p_day and ip.source <> 'benchmark'
      -- as app.price_of_record
      order by ip.ingredient_id, ip.effective_from, ip.entered_by is null,
               array_position(array['cfdi', 'nota', 'sr_import', 'manual']::app.ingredient_price_source[], ip.source), ip.created_at desc
    ) x
    order by x.ingredient, x.day
  loop
    if ingredient_id is distinct from p.ingredient then
      ingredient_id := p.ingredient; since := null; old_price := null; was := null;
    end if;
    if was > 0 and round(p.price / was, 4) >= 1.2 then
      since := coalesce(since, p.day);
      old_price := was;
    elsif since is not null and round(p.price / old_price, 4) < 1.2 then
      since := null;
      old_price := null;
    end if;
    was := p.price;
    if p.last_one and since is not null then
      new_price := p.price;
      return next;
    end if;
  end loop;
end
$$;

-- What is wrong now --------------------------------------------------------------------------------------
create function app.alert_problems(p_tenant uuid)
returns table (kind text, location_id uuid, ingredient_id uuid, menu_item_id uuid, stock_count_id uuid, value numeric, data jsonb)
language sql stable set search_path = '' as $$
  -- under the minimum of the branch, never at it
  select 'low_stock', il.location_id, i.id, null::uuid, null::uuid, (h.qty <= 0)::int::numeric,
         jsonb_build_object('name', i.name, 'base_unit', i.base_unit, 'on_hand', trim_scale(h.qty)::text, 'min_qty', trim_scale(il.min_qty)::text,
                            'suggested_qty', trim_scale(coalesce(il.max_qty, il.min_qty) - h.qty)::text)
  from public.ingredient i
  join public.ingredient_location il on il.tenant_id = i.tenant_id and il.ingredient_id = i.id
  left join public.stock_level sl on sl.tenant_id = i.tenant_id and sl.ingredient_id = i.id and sl.location_id = il.location_id
  cross join lateral (select coalesce(sl.on_hand, 0) as qty) h
  where i.tenant_id = p_tenant and i.is_active and not i.is_prepared and h.qty < il.min_qty

  union all
  (with recursive rise as materialized (
    select * from app.price_rises(p_tenant, app.tenant_today(p_tenant))
  ), walk(dish, recipe, depth) as (
    -- the recipes in force of the dishes on the menu, and of the preparations inside
    select m.id, app.recipe_of_record(m.id, null, app.tenant_today(p_tenant)), 0
    from public.menu_item m where m.tenant_id = p_tenant and m.is_active and exists (select 1 from rise)
    union
    select w.dish, app.recipe_of_record(null, coalesce(sr.produces_ingredient_id, i.id), app.tenant_today(p_tenant)), w.depth + 1
    from walk w
    join public.recipe_line rl on rl.recipe_id = w.recipe
    left join public.recipe sr on sr.id = rl.sub_recipe_id
    left join public.ingredient i on i.id = rl.ingredient_id and i.is_prepared
    where w.depth < 8 and coalesce(sr.produces_ingredient_id, i.id) is not null
  ), dish as (
    select u.ingredient_id, jsonb_agg(m.id order by m.name, m.id) as ids,
           jsonb_agg(jsonb_build_object('menu_item_id', m.id, 'name', m.name) order by m.name, m.id) as names
    from (select distinct rl.ingredient_id, w.dish from walk w join public.recipe_line rl on rl.recipe_id = w.recipe
          where rl.ingredient_id in (select r.ingredient_id from rise r)) u
    join public.menu_item m on m.id = u.dish
    group by u.ingredient_id
  )
  select 'price_increase', null::uuid, i.id, null::uuid, null::uuid, round(r.new_price * case i.base_unit when 'pza' then 1 else 1000 end, 2),
         jsonb_build_object('name', i.name, 'base_unit', i.base_unit, 'since', r.since, 'old_unit_price', trim_scale(r.old_price)::text,
                            'new_unit_price', trim_scale(r.new_price)::text,
                            'change_pct', trim_scale(round((r.new_price / r.old_price - 1) * 100, 2))::text,
                            'affected_menu_item_ids', coalesce(d.ids, '[]'), 'dishes', coalesce(d.names, '[]'))
  from rise r join public.ingredient i on i.id = r.ingredient_id left join dish d on d.ingredient_id = r.ingredient_id)

  union all
  -- each count that is still the last one of something it found missing there, until that is counted again; with the differences and the "Faltó" of the Conteos screen (v1/stock_entries.py; the app leaves out
  -- half a gram or a twentieth of a piece as rounding)
  select 'inventory_variance', c.location_id, null::uuid, null::uuid, c.id, 0,
         jsonb_build_object('count_id', c.id, 'closed_at', c.closed_at, 'difference_value', x.difference, 'over_tolerance_value', x.over_tolerance,
                            'missing_value', x.missing, 'missing', x.lines)
  from (select k.*, last.ingredients from public.stock_count k
        join (select o.id, array_agg(o.ingredient_id) as ingredients
              from (select distinct on (n.location_id, l.ingredient_id) n.id, l.ingredient_id
                    from public.stock_count n join public.stock_count_line l on l.tenant_id = n.tenant_id and l.count_id = n.id
                    where n.tenant_id = p_tenant and n.status = 'closed' and l.counted_qty is not null
                    order by n.location_id, l.ingredient_id, n.closed_at desc, n.id desc) o
              group by o.id) last on last.id = k.id) c
  cross join lateral (
    select sum(d.money)::bigint as difference, coalesce(sum(d.money) filter (where d.is_over), 0)::bigint as over_tolerance,
           -coalesce(sum(d.money) filter (where d.is_missing), 0)::bigint as missing,
           jsonb_agg(jsonb_build_object('ingredient_id', d.id, 'name', d.name, 'value', -d.money) order by d.money, d.name, d.id)
             filter (where d.is_missing and d.money < 0) as lines
    from (
      select i.id, i.name, o.is_over,
             o.is_over and i.is_active and i.id = any (c.ingredients) and m.qty <= case i.base_unit when 'pza' then -0.05 else -0.5 end as is_missing,
             case when e.unit_cost is null then 0 else coalesce(m.money, 0) end as money
      from public.stock_count_line l
      join public.tenant t on t.id = l.tenant_id
      join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
      left join public.stock_count_expected e on e.tenant_id = l.tenant_id and e.count_line_id = l.id
      left join public.ingredient_location il on il.tenant_id = l.tenant_id and il.ingredient_id = l.ingredient_id and il.location_id = c.location_id
      cross join lateral (
        select coalesce(sum(s.qty_delta), 0) as qty, sum(s.value) as money from public.stock_movement s
        where s.tenant_id = l.tenant_id and s.source_type = 'stock_count' and s.source_id = c.id and s.kind = 'count_adjustment'
          and s.ingredient_id = l.ingredient_id) m
      cross join lateral (
        select abs(m.qty) * 100 > coalesce(il.tolerance_pct, (t.settings ->> 'variance_tolerance_pct')::numeric, 3)
                                  * greatest(l.counted_qty - m.qty, 0) as is_over) o
      where l.tenant_id = c.tenant_id and l.count_id = c.id and l.counted_qty is not null) d) x
  where x.missing > 0

  union all
  -- a dish over its own target, as Costos says it
  -- shortcut: costs every dish at every branch on each read (0.6 ms each: 0.7 s for 400 dishes at 3 branches); keep the costs of the
  -- day when a restaurant is larger than that
  select 'margin_breach', l.id, null::uuid, d.menu_item_id, null::uuid, -round(100 - d.food_cost_pct, 1),
         jsonb_build_object('name', d.name, 'food_cost_pct', trim_scale(d.food_cost_pct)::text, 'target_food_cost_pct', trim_scale(d.target)::text,
                            'suggested_price', d.suggested_price)
  from public.location l
  cross join lateral app.dish_costs(l.id, app.business_today(l.id)) d
  where l.tenant_id = p_tenant and d.over_target
$$;

-- The rows follow the problems ----------------------------------------------------------------------------
create function app.refresh_alerts() returns void
language plpgsql security definer set search_path = '' as $$
declare
  t constant uuid := app.current_tenant_id();
  wrong jsonb;
begin
  if t is null then
    raise exception 'the request carries no tenant' using errcode = '42501';
  end if;
  -- one at a time: a second read does not wait, it shows the rows as they are. Only the first ever is waited for.
  if not pg_try_advisory_xact_lock(hashtextextended('alerts:' || t::text, 0)) then
    if exists (select 1 from public.tenant x where x.id = t and x.alerts_read_at is not null) then
      return;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('alerts:' || t::text, 0));
    if exists (select 1 from public.tenant x where x.id = t and x.alerts_read_at is not null) then
      return;
    end if;
  end if;
  select coalesce(jsonb_agg(to_jsonb(p)), '[]') into wrong from app.alert_problems(t) p;

  update public.alert a set status = 'resolved', threshold = null
  where a.tenant_id = t and a.data is not null and a.status <> 'resolved' and (
    not exists (
      select 1 from jsonb_populate_recordset(null::public.alert, wrong) p
      where p.kind = a.kind and p.location_id is not distinct from a.location_id and p.ingredient_id is not distinct from a.ingredient_id
        and p.menu_item_id is not distinct from a.menu_item_id and p.stock_count_id is not distinct from a.stock_count_id)
    -- it ended and came back while nobody looked. A price: it went under the line, and the rise after that was entered since the row
    -- was written. A late invoice or a cancelled one that only moves the day it rose changes nothing.
    or a.kind = 'price_increase' and exists (
      select 1 from jsonb_populate_recordset(null::public.alert, wrong) p
      join public.ingredient_price low on low.tenant_id = t and low.ingredient_id = p.ingredient_id and low.source <> 'benchmark'
        and low.effective_from > (a.data ->> 'since')::date and low.effective_from < (p.data ->> 'since')::date
        and round(low.unit_price_net / (a.data ->> 'old_unit_price')::numeric, 4) < 1.2
      join public.ingredient_price up on up.tenant_id = t and up.ingredient_id = p.ingredient_id and up.source <> 'benchmark'
        and up.effective_from = (p.data ->> 'since')::date and up.created_at > a.updated_at
      where p.kind = a.kind and p.ingredient_id = a.ingredient_id)
    -- a stock: there was enough after some movement since then, for the minimum of that moment
    or a.kind = 'low_stock' and exists (
      select 1 from (
        select m.created_at, sum(m.qty_delta) as own, sum(sum(m.qty_delta)) over (order by m.created_at desc) as later
        from public.stock_movement m
        where m.tenant_id = t and m.location_id = a.location_id and m.ingredient_id = a.ingredient_id and m.created_at > a.updated_at
        group by m.created_at) s
      join public.stock_level sl on sl.tenant_id = t and sl.location_id = a.location_id and sl.ingredient_id = a.ingredient_id
      join public.ingredient_location il on il.tenant_id = t and il.location_id = a.location_id and il.ingredient_id = a.ingredient_id
      where sl.on_hand - s.later + s.own >= case when s.created_at < il.updated_at then (a.data ->> 'min_qty')::numeric else il.min_qty end)
    -- the same for a dish: some day since then it reached its goal
    or a.kind = 'margin_breach' and exists (
      select 1 from public.dish_cost_snapshot s
      join public.location l on l.id = s.location_id
      where s.tenant_id = t and s.menu_item_id = a.menu_item_id and s.location_id = a.location_id and s.price_net > 0
        and s.date > (a.updated_at at time zone l.timezone)::date and s.date < app.business_today(l.id)
        and round(100.0 * s.cost / s.price_net, 4) <= (a.data ->> 'target_food_cost_pct')::numeric));

  update public.alert a
  set data = p.data, value = p.value,
      status = case when p.value > a.threshold then 'open' else a.status end,
      acknowledged_by = case when p.value > a.threshold then null else a.acknowledged_by end,
      acknowledged_at = case when p.value > a.threshold then null else a.acknowledged_at end,
      threshold = case when p.value > a.threshold then null else a.threshold end
  from jsonb_populate_recordset(null::public.alert, wrong) p
  where a.tenant_id = t and a.data is not null and a.status <> 'resolved' and p.kind = a.kind
    and p.location_id is not distinct from a.location_id and p.ingredient_id is not distinct from a.ingredient_id
    and p.menu_item_id is not distinct from a.menu_item_id and p.stock_count_id is not distinct from a.stock_count_id
    and (a.data, a.value) is distinct from (p.data, p.value);

  insert into public.alert (tenant_id, location_id, kind, ingredient_id, menu_item_id, stock_count_id, value, data)
  select t, p.location_id, p.kind, p.ingredient_id, p.menu_item_id, p.stock_count_id, p.value, p.data
  from jsonb_populate_recordset(null::public.alert, wrong) p
  on conflict (tenant_id, kind, location_id, (coalesce(ingredient_id, menu_item_id, stock_count_id))) where data is not null and status <> 'resolved' do nothing;
  update public.tenant x set alerts_read_at = now() where x.id = t and x.alerts_read_at is null;
exception when foreign_key_violation or deadlock_detected then
  -- a count or an import was being undone: the rows stay as they were and the next read makes them match, if there was ever one
  if exists (select 1 from public.tenant x where x.id = t and x.alerts_read_at is null) then
    raise;
  end if;
end
$$;

-- Seen, or not seen again ---------------------------------------------------------------------------------
-- p_level: the `value` on the person's screen. A row that is worse than that by now stays open.
create function app.set_alert_seen(p_id uuid, p_seen boolean, p_note text default null, p_request_id text default null, p_level numeric default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  w record;
  a public.alert;
begin
  w := app.finance_actor('alerts.read');
  if exists (select 1 from public.membership m
             where m.tenant_id = w.tenant_id and m.user_id = (app.api_caller()).user_id and m.role = 'support') then
    raise exception 'support reads the alerts and marks none' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('alerts:' || w.tenant_id::text, 0));
  select * into a from public.alert x
  where x.tenant_id = w.tenant_id and x.id = p_id and x.data is not null
    and (x.location_id is null or w.all_locations or x.location_id = any (w.location_ids))
    and (x.kind = 'low_stock' or app.has_permission('costing.read'));
  if not found then
    raise exception 'alert % not found', p_id using errcode = 'P0002';
  end if;
  -- what ended stays ended, and the first who saw it stays
  if a.status = 'resolved' or (a.status = 'open') <> p_seen or p_seen and a.value > p_level then
    return;
  end if;
  update public.alert x
  set status = case when p_seen then 'acknowledged' else 'open' end, threshold = case when p_seen then x.value end,
      acknowledged_by = case when p_seen then (app.api_caller()).user_id end, acknowledged_at = case when p_seen then now() end
  where x.id = a.id;
  perform app.api_audit(case when p_seen then 'alert.seen' else 'alert.unseen' end, 'alert', a.id, jsonb_build_object('status', a.status),
                        jsonb_strip_nulls(jsonb_build_object('status', case when p_seen then 'acknowledged' else 'open' end, 'note', p_note)),
                        p_request_id);
end
$$;

revoke all on function app.price_rises(uuid, date), app.alert_problems(uuid) from public, anon, authenticated, service_role;
revoke all on function app.refresh_alerts(), app.set_alert_seen(uuid, boolean, text, text, numeric) from public, anon, service_role;
grant execute on function app.refresh_alerts(), app.set_alert_seen(uuid, boolean, text, text, numeric) to authenticated;
