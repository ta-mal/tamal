-- TM-186: ingredients and dish recipes from a spreadsheet, all or nothing, and its undo (`/v1/ingredients/import`).
--
-- The API checks the rows (apps/api v1/ingredient_import.py) and sends only what is right; app.import_ingredients writes it in one call
-- through the functions the ingredient and recipe routes use, so versions, costs and audit rows are the same as if it were typed. A price
-- is a typed one (source manual, entered_by) and its source_ref is 'import:<id>'.
-- app.undo_ingredient_import takes back exactly that: the prices and the ingredients it made are deleted, and so is each recipe version it
-- made; the versions that one closed get back the end they had. Once anything of it was used or changed it is 23001 (409).
-- Both: an account session with inventory.write over every location (42501), app.inventory_lock.

create table public.ingredient_import (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  created_by uuid not null,
  ingredient_ids uuid[] not null,
  recipes jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id)
);
select app.finish_table('public.ingredient_import', 'tenant');
select app.require_permission('public.ingredient_import', 'inventory.read');
comment on column public.ingredient_import.ingredient_ids is 'The ingredients it created';
comment on column public.ingredient_import.recipes is
  'The versions it created: [{id, before: {<id of each earlier version>: <its effective_to then>}}]';

-- Who may import; with p_lock, what is read next stays as read until the transaction ends.
create function app.ingredient_import_guard(p_lock boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  w constant record := app.inventory_writer();
begin
  perform app.ingredient_check_all(w.tenant_id, w.all_locations, w.location_ids);
  if p_lock then
    perform app.inventory_lock(w.tenant_id);
  end if;
end
$$;

-- The cost snapshots of p_dishes and of the dishes that use p_ingredients, once each (app.recost_ingredient is for one ingredient).
create function app.recost_import(p_tenant uuid, p_dishes uuid[], p_ingredients uuid[], p_from date) returns void
language plpgsql set search_path = ''
as $$
declare
  last_day constant date := (app.tenant_days(p_tenant)).last_day;
  items constant uuid[] := array(
    select unnest(p_dishes) union
    select unnest(app.dish_cost_items_using(p_tenant, i)) from unnest(p_ingredients) i);
begin
  if items <> '{}' and p_from <= last_day then
    perform app.compute_dish_costs_for(p_tenant, items, greatest(p_from, last_day - 399), last_day);
  end if;
end
$$;

-- `p_doc`: {location_id, ingredients: [IngredientCreate], costs: [{ingredient_id, unit_cost}],
--           recipes: [{target_id, lines: [{ingredient_id or new, qty, unit}]}]}; `new` is the place (from 1) in `ingredients`.
create function app.import_ingredients(p_doc jsonb, p_request_id text default null, out import_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  started timestamptz;
  day date;
  e jsonb;
  made uuid[] := '{}';
  one uuid;
  priced jsonb;
  before jsonb;
  recipes jsonb := '[]';
begin
  perform app.ingredient_import_guard(true);
  w := app.inventory_writer();
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, (p_doc ->> 'location_id')::uuid);
  -- app.apply_recipe takes its dish's lock and then the snapshots': take every dish's before the first snapshot
  perform pg_advisory_xact_lock(hashtextextended('pending_change_target:' || t.id, 0))
  from (select r ->> 'target_id' as id from jsonb_array_elements(p_doc -> 'recipes') r order by 1) t;
  import_id := app.uuid_v7();
  started := clock_timestamp();  -- not now(): what waited for the lock before us is not "after" the import
  day := app.price_today(w.tenant_id);

  for e in select x.value from jsonb_array_elements(p_doc -> 'ingredients') with ordinality x order by x.ordinality loop
    select c.id into one from app.create_ingredient(e - 'unit_cost', p_request_id) c;
    made := made || one;
  end loop;

  with typed as (
    select made[x.ordinality] as id, app.typed_unit_cost(x.value) as cost
    from jsonb_array_elements(p_doc -> 'ingredients') with ordinality x
    union all
    select (x.value ->> 'ingredient_id')::uuid, app.typed_unit_cost(x.value) from jsonb_array_elements(p_doc -> 'costs') x
  ), was as materialized (
    select t.id, t.cost, (select p.unit_price_net from app.price_of_record(i.id, day) p) as old
    from typed t
    join public.ingredient i on i.tenant_id = w.tenant_id and i.id = t.id and i.is_active and not i.is_prepared
    where t.cost is not null
  ), ins as (
    insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source, source_ref, entered_by, created_at)
    select w.tenant_id, was.id, was.cost, day, 'manual', 'import:' || import_id, (app.api_caller()).user_id, clock_timestamp() from was)
  select coalesce(jsonb_agg(jsonb_build_object('ingredient_id', was.id, 'was', trim_scale(was.old)::text,
                                               'unit_cost', trim_scale(was.cost)::text)), '[]') into priced from was;

  for e in select x.value from jsonb_array_elements(p_doc -> 'recipes') x loop
    select coalesce(jsonb_object_agg(r.id, r.effective_to), '{}') into before
    from public.recipe r where r.tenant_id = w.tenant_id and r.menu_item_id = (e ->> 'target_id')::uuid;
    select u.id into one from app.upsert_recipe(jsonb_build_object(
      'target_kind', 'menu_item', 'target_id', e -> 'target_id', 'yield_qty', 1,
      'lines', (select jsonb_agg(l.value || jsonb_build_object('ingredient_id',
                         coalesce(l.value ->> 'ingredient_id', made[(l.value ->> 'new')::int]::text)) order by l.ordinality)
                from jsonb_array_elements(e -> 'lines') with ordinality l)), p_request_id) u;
    if not before ? one::text then  -- the same recipe again writes nothing
      recipes := recipes || jsonb_build_object('id', one, 'before', before);
    end if;
  end loop;
  -- a recipe costs its own dish; the other dishes a changed cost moves are costed here
  perform app.recost_import(w.tenant_id, '{}', array(select (c ->> 'ingredient_id')::uuid from jsonb_array_elements(p_doc -> 'costs') c), day);

  insert into public.ingredient_import (id, tenant_id, created_by, ingredient_ids, recipes, created_at)
  values (import_id, w.tenant_id, (app.api_caller()).user_id, made, recipes, started);
  perform app.api_audit('ingredients.imported', 'ingredient_import', import_id, null,
                        jsonb_build_object('ingredient_ids', made, 'costs', priced, 'recipes', recipes), p_request_id);
end
$$;

create function app.undo_ingredient_import(p_id uuid, p_request_id text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  m public.ingredient_import;
  ref constant text := 'import:' || p_id;
  used constant text := 'Ya usaste o cambiaste algo de esta importación (una venta, existencias, un costo o una receta). Ya no se puede deshacer.';
  priced uuid[];
  versions uuid[];
  dishes uuid[];
  moved uuid[];
  day date;
begin
  perform app.ingredient_import_guard(true);
  w := app.inventory_writer();
  select * into m from public.ingredient_import x where x.tenant_id = w.tenant_id and x.id = p_id;
  if not found then
    raise exception 'import % not found', p_id using errcode = 'P0002';
  end if;
  select coalesce(array_agg(p.ingredient_id), '{}'), min(p.effective_from) into priced, day
  from public.ingredient_price p where p.tenant_id = w.tenant_id and p.source_ref = ref;
  versions := array(select (e ->> 'id')::uuid from jsonb_array_elements(m.recipes) e);
  select coalesce(array_agg(r.menu_item_id), '{}'), least(day, min(r.effective_from)) into dishes, day
  from public.recipe r where r.tenant_id = w.tenant_id and r.id = any (versions);
  -- the dishes whose cost it moved: by their recipe or by a cost, also through a preparation
  moved := array(select unnest(dishes) union
                 select unnest(app.dish_cost_items_using(w.tenant_id, i)) from unnest(priced) i);

  if exists (select 1 from public.ingredient i where i.tenant_id = w.tenant_id and i.id = any (m.ingredient_ids) and i.version <> 1)
     or exists (select 1 from public.ingredient_price p
                where p.tenant_id = w.tenant_id and p.ingredient_id = any (m.ingredient_ids || priced)
                  and p.source_ref is distinct from ref and p.created_at > m.created_at)
     or exists (select 1 from public.stock_movement s
                where s.tenant_id = w.tenant_id and s.ingredient_id = any (m.ingredient_ids || priced) and s.created_at > m.created_at)
     -- a recipe is never edited: a change is a later version
     or exists (select 1 from public.recipe r
                join public.recipe n on n.tenant_id = r.tenant_id and n.menu_item_id = r.menu_item_id and n.recipe_version > r.recipe_version
                where r.tenant_id = w.tenant_id and r.id = any (versions))
     -- a sale of one of those dishes: its line came or was sent later, or was taken from stock later
     or exists (select 1 from public.pos_order_line l
                where l.tenant_id = w.tenant_id and l.menu_item_id = any (moved)
                  and (l.created_at > m.created_at or l.sent_at > m.created_at
                       or exists (select 1 from public.stock_movement s
                                  where s.tenant_id = l.tenant_id and s.source_type = 'order_line' and s.source_line_id = l.id
                                    and s.created_at > m.created_at)))
     or exists (select 1 from public.waste_entry x
                where x.tenant_id = w.tenant_id and x.menu_item_id = any (moved) and x.created_at > m.created_at) then
    raise exception 'import % was used', p_id using errcode = '23001', hint = used;
  end if;

  delete from public.recipe_line l where l.tenant_id = w.tenant_id and l.recipe_id = any (versions);
  delete from public.recipe r where r.tenant_id = w.tenant_id and r.id = any (versions);
  update public.recipe r set effective_to = b.value::date
  from jsonb_array_elements(m.recipes) e, jsonb_each_text(e -> 'before') b
  where r.tenant_id = w.tenant_id and r.id = b.key::uuid and r.effective_to is distinct from b.value::date;
  delete from public.ingredient_price p
  where p.tenant_id = w.tenant_id and p.source_ref = ref and p.ingredient_id = any (priced);
  delete from public.ingredient_location l where l.tenant_id = w.tenant_id and l.ingredient_id = any (m.ingredient_ids);
  begin
    delete from public.ingredient i where i.tenant_id = w.tenant_id and i.id = any (m.ingredient_ids);
  exception when foreign_key_violation or restrict_violation then  -- a recipe, a count, an option... points at one
    raise exception 'an ingredient of import % is in use', p_id using errcode = '23001', hint = used;
  end;
  perform app.recost_import(w.tenant_id, moved, '{}', day);
  delete from public.ingredient_import x where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('ingredients.import_undone', 'ingredient_import', p_id,
                        jsonb_build_object('ingredient_ids', m.ingredient_ids, 'cost_ids', priced, 'recipes', m.recipes), null, p_request_id);
end
$$;

revoke all on function app.recost_import(uuid, uuid[], uuid[], date) from public, anon, authenticated, service_role;
revoke all on function app.ingredient_import_guard(boolean), app.import_ingredients(jsonb, text), app.undo_ingredient_import(uuid, text)
  from public, anon, service_role;
grant execute on function app.ingredient_import_guard(boolean), app.import_ingredients(jsonb, text), app.undo_ingredient_import(uuid, text)
  to authenticated;
