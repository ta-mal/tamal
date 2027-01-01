-- TM-2231: a recipe that someone else changed is not written over.
--
-- app.upsert_recipe takes an optional `recipe_version`, the `recipe_version` of the recipe the sender saw
-- (0: it saw none). When the recipe of record today is another one it raises TM409 (the API's 409
-- version_conflict) and writes nothing. The check is under the locks every save already takes, so two saves
-- at once cannot both pass. Without the field it saves as before, and the same recipe again still writes
-- nothing. Same body as 20261225140000 otherwise; `create or replace` keeps the grants and the owner.

create or replace function app.upsert_recipe(p_values jsonb, p_request_id text default null, out id uuid)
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
  seen int := (kept ->> 'recipe_version')::int;  -- TM-2231: the version the sender saw; absent: not checked
  now_version int;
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
  today := app.price_today(w.tenant_id);  -- the business day, as the inventory's writes (was app.tenant_today)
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

  -- TM-2231: after the locks above, so two saves cannot both pass; after the "same recipe" answer, so a
  -- retry of a save that went in is not refused. Compared with what a screen reads today (0: no recipe).
  if seen is not null then
    select coalesce(max(x.recipe_version), 0) into now_version from public.recipe x
    where x.id = app.recipe_of_record(item, produces, today);
    if seen <> now_version then
      raise exception 'the recipe is at version %', now_version using errcode = 'TM409';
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
    -- from its start, as app.recost_ingredient and app.recost_import (was greatest(eff, t.first_day): the business day
    -- before the calendar one was left out, and an import's undo then wrote it)
    perform app.compute_dish_costs_for(w.tenant_id, items, greatest(eff, t.last_day - 399), t.last_day);
  end if;
  id := r.id;
end
$$;
