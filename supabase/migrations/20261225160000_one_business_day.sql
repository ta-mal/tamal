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
