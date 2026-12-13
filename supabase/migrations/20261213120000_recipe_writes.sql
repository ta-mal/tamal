-- TM-180: the back office writes recipes and sub-recipes on the real API (`POST /v1/recipes`); a person's capture is
-- written directly (pending_change stays for the AI: app.apply_recipe keeps working).
--
-- app.insert_recipe_version is the part of apply_recipe both paths share: the next recipe_version of the target
-- (a dish or the ingredient a sub-recipe makes) and its row. apply_recipe calls it; behavior unchanged.
--
-- app.upsert_recipe (authenticated; account session with `inventory.write` re-checked in the membership, else 42501;
-- a recipe is the same at every location, so a scope over every location is needed, as apply_recipe's D1):
-- - takes app.inventory_lock (the same lock the ingredient writes take, so a recipe cannot race an archive);
-- - the target: a menu item (`target_kind` menu_item) or an ingredient (`ingredient`, which becomes is_prepared);
--   one that is not the tenant's is P0002 (404); an archived ingredient is 22023;
-- - `effective_from` null = today at the business day (app.tenant_today); before today is 22023 (past sales keep the
--   recipe they were costed with); a version of the target that already starts after it is 22023;
-- - version = max + 1. A confirmed version closes the confirmed ones still in effect: effective_to = effective_from - 1
--   (one that starts the same day ends that day and loses to the higher version). A draft closes nothing;
-- - each line: an active ingredient of the tenant, qty > 0 and unit -> qty_base through app.unit_factor (22023, field
--   `lines[i].unit`). A prepared ingredient becomes `sub_recipe_id` = its recipe of record on `effective_from` (the
--   costing engine re-resolves it by the ingredient it makes on each day it costs, so a later version of that
--   sub-recipe is picked up without rewriting this line); none in effect is 22023;
-- - a cycle (a sub-recipe that reaches itself through its lines) is 23514 'recipe_cycle'; the recipe_line trigger stays
--   the backstop;
-- - the same recipe again (same lines, yield, status; the latest version already in effect) writes nothing and answers
--   that version;
-- - takes the lock apply_recipe takes for the same target ('pending_change_target:<id>'), so an AI change and a direct
--   write never both compute the next version; a unique index on (tenant, target, recipe_version) is the backstop;
-- - one audit row `recipe.created`; the snapshots of the dishes the recipe can move are recomputed from its start.

-- A target (a dish or the ingredient a sub-recipe makes) has one row per version.
create unique index recipe_target_version_key
  on public.recipe (tenant_id, (coalesce(menu_item_id, produces_ingredient_id)), recipe_version);

-- What the person captured for a line (a quantity in a unit); `qty_base` stays what costing uses. Null for a line the
-- AI path or an older version wrote: those read back as qty_base in the base unit.
alter table public.recipe_line add column qty numeric(18, 6), add column unit text;
select app.tag('public.recipe_line', 'unit=quantity', array['qty']);
select app.add_text_checks('public.recipe_line');

-- A pending recipe change is stale (the conflict path) when a confirmed version starts after today: applying it would
-- make a higher version that hides the scheduled one. Same as 20261202090000 otherwise.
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
               and f.effective_from > app.tenant_today((select m.tenant_id from public.menu_item m where m.id = target_id)))
           then -1
           else (select r.recipe_version from public.recipe r
                 where r.id = app.recipe_of_record(target_id, null,
                   app.tenant_today((select m.tenant_id from public.menu_item m where m.id = target_id)))) end
    when 'import_batch.approve' then
      (select b.version from public.import_batch b where b.id = target_id)
    when 'import_batch.rollback' then
      (select b.version from public.import_batch b where b.id = target_id)
  end
$$;

create function app.insert_recipe_version(
  p_tenant uuid, p_item uuid, p_produces uuid, p_from date, p_yield numeric, p_status app.recipe_status
) returns public.recipe
language plpgsql set search_path = ''
as $$
declare
  r public.recipe;
begin
  insert into public.recipe (tenant_id, menu_item_id, produces_ingredient_id, recipe_version, effective_from, yield_qty, status)
  values (p_tenant, p_item, p_produces,
          (select coalesce(max(x.recipe_version), 0) + 1 from public.recipe x
           where x.tenant_id = p_tenant and coalesce(x.menu_item_id, x.produces_ingredient_id) = coalesce(p_item, p_produces)),
          p_from, p_yield, p_status)
  returning * into r;
  return r;
end
$$;

-- apply_recipe (20261107100000) with the shared insert.
create or replace function app.apply_recipe(pc public.pending_change) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  after jsonb := pc.diff -> 'after';
  today date := app.tenant_today(pc.tenant_id);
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

-- The lines of a recipe as a sorted key, to tell whether two recipes are the same: [[made, qty_base, yield_pct], ...]
-- over {made, qty_base, pct} objects (made = the ingredient a line costs, or the one its sub-recipe makes).
create function app.recipe_lines_key(p_lines jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_array(e ->> 'made', round((e ->> 'qty_base')::numeric, 6),
                                              coalesce(round((e ->> 'pct')::numeric, 4), -1))
                            order by e ->> 'made', round((e ->> 'qty_base')::numeric, 6),
                                     coalesce(round((e ->> 'pct')::numeric, 4), -1)), '[]')
  from jsonb_array_elements(p_lines) e
$$;

-- POST /v1/recipes. `p_values` is the contract's RecipeUpsert.
create function app.upsert_recipe(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  kind text := kept ->> 'target_kind';
  target uuid := (kept ->> 'target_id')::uuid;
  item uuid;
  produces uuid;
  today date;
  eff date;
  yield numeric := app.inv_num(kept, 'yield_qty', 0, null, true);
  status text := coalesce(kept ->> 'status', 'confirmed');
  ing public.ingredient;
  l jsonb;
  n bigint;
  qty_base numeric;
  pct numeric;
  sub uuid;
  lines jsonb := '[]';
  prev public.recipe;
  r public.recipe;
  items uuid[];
  t record;
begin
  w := app.inventory_writer();
  perform app.inventory_lock(w.tenant_id);
  perform pg_advisory_xact_lock(hashtextextended('pending_change_target:' || target::text, 0));  -- apply_recipe's key
  if not app.menu_covers_all(w.tenant_id, w.all_locations, w.location_ids) then
    raise exception 'a recipe is the same at every location: a scope over every location is needed' using errcode = '42501';
  end if;
  if kind not in ('menu_item', 'ingredient') then
    raise exception 'target_kind is menu_item or ingredient' using errcode = '22023', detail = 'target_kind';
  end if;
  if status not in ('draft', 'confirmed') then
    raise exception 'status is draft or confirmed' using errcode = '22023', detail = 'status';
  end if;
  if yield is null or not app.stored_positive(yield, 6) then
    raise exception 'yield_qty must be above 0' using errcode = '22023', detail = 'yield_qty';
  end if;
  if jsonb_typeof(kept -> 'lines') is distinct from 'array' or jsonb_array_length(kept -> 'lines') = 0 then
    raise exception 'a recipe needs lines' using errcode = '22023', detail = 'lines';
  end if;
  today := app.tenant_today(w.tenant_id);
  eff := coalesce((kept ->> 'effective_from')::date, today);
  if eff < today then
    raise exception 'effective_from cannot be before today' using errcode = '22023', detail = 'effective_from';
  end if;
  if kind = 'menu_item' then
    perform 1 from public.menu_item m where m.id = target and m.tenant_id = w.tenant_id;
    if not found then
      raise exception 'menu item % not found', target using errcode = 'P0002';
    end if;
    item := target;
  else
    select * into ing from public.ingredient i where i.id = target and i.tenant_id = w.tenant_id;
    if not found then
      raise exception 'ingredient % not found', target using errcode = 'P0002';
    end if;
    if not ing.is_active then
      raise exception 'the ingredient is archived' using errcode = '22023', detail = 'target_id';
    end if;
    produces := target;
  end if;

  for l, n in select e.value, e.ordinality from jsonb_array_elements(kept -> 'lines') with ordinality e loop
    select * into ing from public.ingredient i
    where i.id = (l ->> 'ingredient_id')::uuid and i.tenant_id = w.tenant_id and i.is_active;
    if not found then
      raise exception 'line %: no such active ingredient', n using errcode = '22023', detail = format('lines[%s].ingredient_id', n - 1);
    end if;
    qty_base := app.inv_num(l, 'qty', 0, null, true);
    if qty_base is null then
      raise exception 'line %: qty is needed', n using errcode = '22023', detail = format('lines[%s].qty', n - 1);
    end if;
    qty_base := round(qty_base * app.unit_factor(ing.id, l ->> 'unit', format('lines[%s].unit', n - 1)), 6);
    pct := app.inv_num(l, 'yield_override_pct', 0, null, true);
    if not app.stored_positive(qty_base, 6) or (pct is not null and not app.stored_positive(pct, 4)) then
      raise exception 'line %: the quantity or yield is too small', n using errcode = '22023', detail = format('lines[%s].qty', n - 1);
    end if;
    if produces is not null and (ing.id = produces or app.ingredient_reaches(w.tenant_id, ing.id, produces)) then
      raise exception 'recipe_cycle' using errcode = '23514', detail = format('lines[%s].ingredient_id', n - 1);
    end if;
    sub := null;
    if ing.is_prepared then
      sub := app.recipe_of_record(null, ing.id, eff);
      if sub is null then
        raise exception 'line %: % has no sub-recipe in effect', n, ing.name
          using errcode = '22023', detail = format('lines[%s].ingredient_id', n - 1);
      end if;
    end if;
    lines := lines || jsonb_build_object('ingredient_id', case when sub is null then ing.id end, 'sub_recipe_id', sub,
                                         'made', ing.id, 'qty_base', qty_base, 'pct', pct,
                                         'qty', round((l ->> 'qty')::numeric, 6), 'unit', l ->> 'unit');
  end loop;

  select * into prev from public.recipe x
  where x.tenant_id = w.tenant_id and coalesce(x.menu_item_id, x.produces_ingredient_id) = target
  order by x.recipe_version desc limit 1;
  if found then
    if exists (select 1 from public.recipe x
               where x.tenant_id = w.tenant_id and coalesce(x.menu_item_id, x.produces_ingredient_id) = target
                 and x.status = 'confirmed' and x.effective_from > eff) then
      raise exception 'a later version of this recipe already starts after that date'
        using errcode = '22023', detail = 'effective_from';
    end if;
    if prev.status::text = status and prev.yield_qty = round(yield, 6) and prev.effective_to is null
       and coalesce(prev.effective_from, eff) <= eff
       and app.recipe_lines_key(lines) = app.recipe_lines_key(
         (select coalesce(jsonb_agg(jsonb_build_object('made', coalesce(rl.ingredient_id, sr.produces_ingredient_id),
                                                      'qty_base', rl.qty_base, 'pct', rl.yield_override_pct)), '[]')
          from public.recipe_line rl left join public.recipe sr on sr.id = rl.sub_recipe_id
          where rl.recipe_id = prev.id)) then
      id := prev.id;
      return;
    end if;
  end if;

  if status = 'confirmed' then
    update public.recipe x
    set effective_to = case when x.effective_from >= eff then eff else eff - 1 end
    where x.tenant_id = w.tenant_id and coalesce(x.menu_item_id, x.produces_ingredient_id) = target
      and x.status = 'confirmed'
      and (x.effective_to is null or x.effective_to >= eff) and (x.effective_from is null or x.effective_from <= eff);
  end if;
  r := app.insert_recipe_version(w.tenant_id, item, produces, eff, yield, status::app.recipe_status);
  for l in select e.value from jsonb_array_elements(lines) e loop
    insert into public.recipe_line (tenant_id, recipe_id, ingredient_id, sub_recipe_id, qty_base, yield_override_pct, qty, unit)
    values (w.tenant_id, r.id, (l ->> 'ingredient_id')::uuid, (l ->> 'sub_recipe_id')::uuid, (l ->> 'qty_base')::numeric,
            (l ->> 'pct')::numeric, (l ->> 'qty')::numeric, l ->> 'unit');
  end loop;
  if produces is not null then
    update public.ingredient i set is_prepared = true where i.id = produces and not i.is_prepared;
  end if;

  perform app.api_audit('recipe.created', 'recipe', r.id,
    case when prev.id is not null then jsonb_build_object('recipe_id', prev.id, 'recipe_version', prev.recipe_version) end,
    jsonb_build_object('target_kind', kind, 'target_id', target, 'recipe_version', r.recipe_version,
                       'effective_from', r.effective_from, 'yield_qty', r.yield_qty, 'status', r.status,
                       'lines', app.recipe_lines_json(r.id)),
    p_request_id);

  -- the dishes this recipe can move, from its start (the dish snapshots are rewritten under their lock)
  select * into t from app.tenant_days(w.tenant_id);
  if eff <= t.last_day then
    perform app.lock_dish_costs(w.tenant_id);
    items := case when item is not null then array[item] else app.dish_cost_items_using(w.tenant_id, produces) end;
    perform app.compute_dish_costs_for(w.tenant_id, items, greatest(eff, t.first_day), t.last_day);
  end if;
  id := r.id;
end
$$;

revoke all on function app.insert_recipe_version(uuid, uuid, uuid, date, numeric, app.recipe_status),
  app.recipe_lines_key(jsonb) from public, anon, authenticated, service_role;
revoke all on function app.upsert_recipe(jsonb, text) from public, anon, service_role;
grant execute on function app.upsert_recipe(jsonb, text) to authenticated;
