-- TM-1497: one "today". Every reader that asks which day a fact belongs to, or whether something is in effect,
-- gets the location's business day, which ends at its cutoff (`location.business_day_cutoff`, 05:00 by default),
-- not at midnight.
--
-- app.business_today (20261019200000_read_rpcs_first4.sql) was the location's calendar date. Menu prices (#486),
-- waste, receipts, counts, invoices, the ingredient import, ingredient prices and, since #1495, recipe saves
-- (app.upsert_recipe) use the business day (app.menu_business_day / app.price_today), so between local midnight and
-- the cutoff the two disagreed by a day: costing, alerts, stock adjustments, report periods, the POS menu and its
-- sync day, the stock and recipe reads and the AI's recipe change read "tomorrow" while the inventory wrote "today".
--
-- 1. app.business_today now applies the location's cutoff, and reads `app.now` (the clock hook app.menu_business_day
--    already reads; never set in production) when set. `app.today` still wins. Every other calendar reader goes
--    through it: app.tenant_today (the first location's), app.tenant_days (the earliest and latest location's), and
--    with them every caller (the list is in the TM-1497 PR). Outside midnight-to-cutoff nothing changes: the business
--    day is the calendar day. Same signature, same grants.
-- 2. app.apply_recipe (the AI's approved recipe.upsert) and the version a recipe proposal carries
--    (app.pending_base_version) take "today" from app.price_today, as app.upsert_recipe does, so an AI change and a
--    direct save of one dish always name the same day (the earliest business day of the tenant's locations). Closes
--    the two `TODO: #1497` of 20261225140000_recipe_business_day.sql. The bodies are otherwise those of
--    20261213120000_recipe_writes.sql.
-- 3. app.refresh_alerts ends a margin alert when some day since it was last written reached the goal. "Since" was
--    the calendar date of its `updated_at`; it is now the business day of that instant, the day app.business_today
--    named when the alert was judged, so a day is neither skipped nor counted twice. The body is otherwise the one
--    of 20261225110000_alerts.sql.

create or replace function app.business_today(loc uuid default null) returns date
language sql stable set search_path = ''
as $$
  select coalesce(
    nullif(current_setting('app.today', true), '')::date,
    (select case when x.local_at::time < x.cutoff then x.local_at::date - 1 else x.local_at::date end
     from (select coalesce(nullif(current_setting('app.now', true), '')::timestamptz, now())
                    at time zone coalesce(l.timezone, 'America/Mexico_City') as local_at,
                  coalesce(l.business_day_cutoff, time '05:00') as cutoff
           from (select 1) one
           left join lateral (
             select y.timezone, y.business_day_cutoff from public.location y
             where y.id = coalesce((select z.id from public.location z where z.id = loc),
                                   (select z.id from public.location z order by z.id limit 1))
           ) l on true) x))
$$;

create or replace function app.apply_recipe(pc public.pending_change) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  after jsonb := pc.diff -> 'after';
  today date := app.price_today(pc.tenant_id);  -- the business day, as app.upsert_recipe (was app.tenant_today)
  previous public.recipe;
  r public.recipe;
  l record;
  t record;
  created jsonb := '[]';
  reused jsonb := '[]';
begin
  perform 1 from public.menu_item m where m.id = pc.target_id and m.tenant_id = pc.tenant_id;
  if not found then
    raise exception 'menu item % not found in the tenant', pc.target_id using errcode = 'P0002';
  end if;
  perform app.recipe_upsert_check(pc);
  select * into previous from public.recipe x where x.id = app.recipe_of_record(pc.target_id, null, today);
  r := app.insert_recipe_version(pc.tenant_id, pc.target_id, null, today, (after ->> 'yield_qty')::numeric, 'confirmed');
  for l in select x.v, x.n from jsonb_array_elements(after -> 'lines') with ordinality as x (v, n) order by x.n loop
    t := app.recipe_line_target(pc.tenant_id, l.v, l.n);
    insert into public.recipe_line (tenant_id, recipe_id, ingredient_id, sub_recipe_id, qty_base, yield_override_pct)
    values (pc.tenant_id, r.id, t.ingredient_id, t.sub_recipe_id, (l.v ->> 'qty_base')::numeric,
            (l.v ->> 'yield_override_pct')::numeric);
    if t.how = 'created' then
      created := created || to_jsonb(t.ingredient_id);
    elsif t.how = 'reused' and not reused @> to_jsonb(t.ingredient_id) then
      reused := reused || to_jsonb(t.ingredient_id);
    end if;
  end loop;
  return jsonb_build_object(
    'before', jsonb_build_object('recipe_id', previous.id, 'recipe_version', previous.recipe_version,
                                 'yield_qty', previous.yield_qty,
                                 'lines', case when previous.id is not null then app.recipe_lines_json(previous.id) end),
    'after', jsonb_build_object('recipe_id', r.id, 'recipe_version', r.recipe_version, 'effective_from', r.effective_from,
                                'yield_qty', r.yield_qty, 'lines', app.recipe_lines_json(r.id),
                                'created_ingredient_ids', created, 'reused_ingredient_ids', reused)
             || app.recompute_after_change(pc.tenant_id, r.effective_from, pc));
end
$$;

create or replace function app.pending_base_version(kind text, target_id uuid, payload jsonb) returns int
language sql stable set search_path = ''
as $$
  select case kind
    when 'ingredient_price.set' then
      (select count(*)::int from public.ingredient_price p where p.ingredient_id = target_id)
    when 'menu_item_price.set' then
      (select count(*)::int from public.menu_item_price p
       where p.menu_item_id = target_id and p.location_id = (payload -> 'values' ->> 'location_id')::uuid)
    when 'recipe.upsert' then
      case when exists (
             select 1 from public.recipe f
             where f.menu_item_id = target_id and f.status = 'confirmed'
               and f.effective_from > app.price_today((select m.tenant_id from public.menu_item m where m.id = target_id)))
           then -1
           else (select r.recipe_version from public.recipe r
                 where r.id = app.recipe_of_record(target_id, null,
                   app.price_today((select m.tenant_id from public.menu_item m where m.id = target_id)))) end
    when 'import_batch.approve' then
      (select b.version from public.import_batch b where b.id = target_id)
    when 'import_batch.rollback' then
      (select b.version from public.import_batch b where b.id = target_id)
  end
$$;

create or replace function app.refresh_alerts() returns void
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
    -- the same for a dish: some day since then it reached its goal (since: the business day of updated_at, #1497)
    or a.kind = 'margin_breach' and exists (
      select 1 from public.dish_cost_snapshot s
      join public.location l on l.id = s.location_id
      cross join lateral (select a.updated_at at time zone l.timezone as at) u
      where s.tenant_id = t and s.menu_item_id = a.menu_item_id and s.location_id = a.location_id and s.price_net > 0
        and s.date > case when u.at::time < l.business_day_cutoff then u.at::date - 1 else u.at::date end
        and s.date < app.business_today(l.id)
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
