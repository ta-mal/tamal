-- TM-179: the back office creates, changes and archives ingredients and storage areas on the real API
-- (`/v1/ingredients`, `/v1/storage-areas`), as areas and stations already are
-- (20261212150000_floor_station_writes.sql).
--
-- Six definers that check the caller with app.inventory_writer() (an account session with `inventory.write`, in its
-- claims and its membership, else 42501 = 403): create/update/archive_ingredient and
-- create/update/archive_storage_area. All inventory writes of a tenant share one advisory lock.
--
-- Ingredient. `purchase_units` are the ingredient's own `unit_conversion` rows (`from_unit` = the unit's name,
-- `to_unit` = the base unit, `factor` = qty_base, `is_default_purchase_unit` = is_default); the list sent replaces the
-- old one (at most one default, no repeated name, not the base unit's own name: 22023 `purchase_units`). `levels` are the
-- ingredient's `ingredient_location` rows, one per location (upserted; a location no longer sent is deleted; min_qty <=
-- max_qty and an ACTIVE storage area of the same location: 22023 `levels`/`max_qty`/`storage_area_id`). `is_prepared` is
-- not written here (the sub-recipe sets it). Name, category, yield, supplier, purchase units and `is_active` belong to
-- the ingredient at every location: they need a scope over every location (else 42501); levels only the locations in the
-- writer's scope (a location outside it is P0002 = 404, and a scoped writer's levels sync never touches another
-- location's).
--
-- In use (23001 = 409, nothing changes): an ingredient (or the sub-recipe that makes it) that a confirmed recipe still
-- in effect (effective_to null or not before today) uses; a storage area that active ingredients are assigned to.
-- Archiving by DELETE and by `is_active: false` run the same checks.
--
-- Each change writes one audit row (app.api_audit, with the request id; before/after hold only what changed); the same
-- values again write none. A `version` that is not the row's is 'stale'.
--
-- app.unit_factor(ingredient, unit) is the one place that converts a quantity in a unit to the ingredient's base unit:
-- the base unit itself (1), one of the ingredient's purchase units, or a global conversion (`ingredient_id` null). Any
-- other unit is 22023 (the field in DETAIL). Later writes (recipes, purchases, waste) call it.
--
-- shortcut: a recipe write racing an archive can still save a recipe that uses an ingredient archived a moment before
-- (recipe writes are not under the inventory lock yet); take the lock there when #180 lands.

-- The contract allows 120 characters for a storage area's name; the table checked 80.
alter table public.storage_area
  drop constraint storage_area_name_check,
  add constraint storage_area_name_check check (char_length(name) <= 120);

-- The member who writes the storeroom: an account session whose role holds inventory.write.
create function app.inventory_writer(out tenant_id uuid, out all_locations boolean, out location_ids uuid[])
language plpgsql stable security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
begin
  c := app.api_caller();
  if (auth.jwt() ->> 'session') is distinct from 'account' or not app.has_permission('inventory.write') then
    raise exception 'inventory.write on an account session is needed to change the storeroom' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, all_locations, location_ids
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'inventory.write' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not change the storeroom', c.user_id using errcode = '42501';
  end if;
  tenant_id := c.tenant_id;
end
$$;

create function app.inventory_lock(p_tenant uuid) returns void
language sql security definer set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('inventory:' || p_tenant::text, 0)) $$;

-- The factor that takes a quantity in p_unit to the ingredient's base unit; 22023 (DETAIL p_field) for another unit.
create function app.unit_factor(p_ingredient uuid, p_unit text, p_field text default 'unit') returns numeric
language plpgsql stable security definer set search_path = ''
as $$
declare
  i public.ingredient;
  f numeric;
begin
  select * into i from public.ingredient x where x.id = p_ingredient;
  if not found then
    raise exception 'ingredient % not found', p_ingredient using errcode = 'P0002';
  end if;
  if p_unit = i.base_unit::text then
    return 1;
  end if;
  select u.factor into f from public.unit_conversion u
  where u.tenant_id = i.tenant_id and u.from_unit = p_unit and u.to_unit = i.base_unit::text
    and (u.ingredient_id = p_ingredient or u.ingredient_id is null)
  order by u.ingredient_id is null limit 1;
  if not found then
    raise exception 'the unit % does not convert to %', p_unit, i.base_unit using errcode = '22023', detail = p_field;
  end if;
  return f;
end
$$;

-- A number of the document (a JSON number or a decimal string), null when absent or null; 22023 outside the range.
create function app.inv_num(
  p_values jsonb, p_key text, p_min numeric, p_max numeric default null, p_above boolean default false
) returns numeric
language plpgsql immutable set search_path = ''
as $$
declare
  n numeric;
begin
  if jsonb_typeof(p_values -> p_key) is null or jsonb_typeof(p_values -> p_key) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_values -> p_key) not in ('number', 'string') then
    raise exception '% must be a number', p_key using errcode = '22023', detail = p_key;
  end if;
  begin
    n := (p_values ->> p_key)::numeric;
  exception when invalid_text_representation then
    raise exception '% must be a number', p_key using errcode = '22023', detail = p_key;
  end;
  if n in ('NaN', 'Infinity', '-Infinity') or n < p_min or (p_above and n = p_min) or n > coalesce(p_max, n) then
    raise exception '% is out of range', p_key using errcode = '22023', detail = p_key;
  end if;
  return n;
end
$$;

-- An optional text of the document: null when absent or null, else not blank, at most p_max characters, trimmed.
create function app.inv_text(p_values jsonb, p_key text, p_max int) returns text
language plpgsql immutable set search_path = ''
as $$
begin
  if jsonb_typeof(p_values -> p_key) is null or jsonb_typeof(p_values -> p_key) = 'null' then
    return null;
  end if;
  return app.floor_name(p_values, p_key, p_max);
end
$$;

-- 22023 `default_supplier_id` unless it is null or an active supplier of the tenant.
create function app.inv_check_supplier(p_tenant uuid, p_supplier uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_supplier is not null and not exists (
       select 1 from public.supplier s where s.tenant_id = p_tenant and s.id = p_supplier and s.is_active) then
    raise exception 'no such active supplier' using errcode = '22023', detail = 'default_supplier_id';
  end if;
end
$$;

-- The contract's PurchaseUnit list, checked and sorted by name: [{name, qty_base, is_default}].
create function app.ingredient_units(p_units jsonb, p_base text) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  u jsonb;
  nm text;
  q numeric;
  d boolean;
  seen text[] := '{}';
  defaults int := 0;
  made jsonb := '[]';
begin
  if jsonb_typeof(p_units) is distinct from 'array' then
    raise exception 'purchase_units is a list' using errcode = '22023', detail = 'purchase_units';
  end if;
  for u in select e.value from jsonb_array_elements(p_units) e loop
    if jsonb_typeof(u) is distinct from 'object' then
      raise exception 'a purchase unit is an object' using errcode = '22023', detail = 'purchase_units';
    end if;
    nm := app.floor_name(u, 'name', 120);
    if lower(nm) = any (seen) or lower(nm) = p_base then
      raise exception 'the purchase unit % is repeated or is the base unit', nm
        using errcode = '22023', detail = 'purchase_units';
    end if;
    seen := seen || lower(nm);
    q := app.inv_num(u, 'qty_base', 0, null, true);
    if q is null then
      raise exception 'qty_base is needed' using errcode = '22023', detail = 'purchase_units';
    end if;
    if jsonb_typeof(u -> 'is_default') is not null and jsonb_typeof(u -> 'is_default') not in ('boolean', 'null') then
      raise exception 'is_default is true or false' using errcode = '22023', detail = 'purchase_units';
    end if;
    d := coalesce((u ->> 'is_default')::boolean, false);
    defaults := defaults + case when d then 1 else 0 end;
    if defaults > 1 then
      raise exception 'only one purchase unit is the default' using errcode = '22023', detail = 'purchase_units';
    end if;
    made := made || jsonb_build_object('name', nm, 'qty_base', q, 'is_default', d);
  end loop;
  return coalesce((select jsonb_agg(e order by lower(e ->> 'name')) from jsonb_array_elements(made) e), '[]');
end
$$;

-- The contract's StockLevel list, checked and sorted by location:
-- [{location_id, storage_area_id, min_qty, max_qty, tolerance_pct}]. A location outside the writer's scope is P0002.
create function app.ingredient_levels(p_tenant uuid, p_all boolean, p_locations uuid[], p_levels jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  l jsonb;
  loc uuid;
  area uuid;
  lo numeric;
  hi numeric;
  tol numeric;
  seen uuid[] := '{}';
  made jsonb := '[]';
begin
  if jsonb_typeof(p_levels) is distinct from 'array' then
    raise exception 'levels is a list' using errcode = '22023', detail = 'levels';
  end if;
  for l in select e.value from jsonb_array_elements(p_levels) e loop
    if jsonb_typeof(l) is distinct from 'object' or jsonb_typeof(l -> 'location_id') is distinct from 'string' then
      raise exception 'a level needs a location' using errcode = '22023', detail = 'levels';
    end if;
    loc := (l ->> 'location_id')::uuid;
    if loc = any (seen) then
      raise exception 'a location has one level' using errcode = '22023', detail = 'levels';
    end if;
    seen := seen || loc;
    perform app.floor_check_scope(p_tenant, p_all, p_locations, loc);
    area := null;
    if jsonb_typeof(l -> 'storage_area_id') = 'string' then
      select a.id into area from public.storage_area a
      where a.tenant_id = p_tenant and a.id = (l ->> 'storage_area_id')::uuid and a.location_id = loc and a.is_active;
      if not found then
        raise exception 'no such active storage area in this location' using errcode = '22023', detail = 'storage_area_id';
      end if;
    elsif jsonb_typeof(l -> 'storage_area_id') is not null and jsonb_typeof(l -> 'storage_area_id') <> 'null' then
      raise exception 'storage_area_id is an id' using errcode = '22023', detail = 'storage_area_id';
    end if;
    lo := app.inv_num(l, 'min_qty', 0);
    hi := app.inv_num(l, 'max_qty', 0);
    tol := app.inv_num(l, 'tolerance_pct', 0, 100);
    if lo is not null and hi is not null and hi < lo then
      raise exception 'max_qty is below min_qty' using errcode = '22023', detail = 'max_qty';
    end if;
    made := made || jsonb_build_object('location_id', loc, 'storage_area_id', area, 'min_qty', lo, 'max_qty', hi,
                                       'tolerance_pct', tol);
  end loop;
  return coalesce((select jsonb_agg(e order by e ->> 'location_id') from jsonb_array_elements(made) e), '[]');
end
$$;

-- The ingredient as the audit row sees it: what the API can change, with the levels of the writer's scope only.
create function app.ingredient_doc(p_tenant uuid, p_id uuid, p_all boolean, p_locations uuid[]) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'name', i.name, 'category', i.category, 'yield_pct', i.default_yield_pct,
    'default_supplier_id', i.default_supplier_id, 'is_active', i.is_active,
    'purchase_units', coalesce((
      select jsonb_agg(jsonb_build_object('name', u.from_unit, 'qty_base', u.factor, 'is_default',
                                          u.is_default_purchase_unit) order by lower(u.from_unit))
      from public.unit_conversion u
      where u.tenant_id = i.tenant_id and u.ingredient_id = i.id and u.to_unit = i.base_unit::text), '[]'),
    'levels', coalesce((
      select jsonb_agg(jsonb_build_object('location_id', l.location_id, 'storage_area_id', l.storage_area_id,
                                          'min_qty', l.min_qty, 'max_qty', l.max_qty,
                                          'tolerance_pct', l.tolerance_pct) order by l.location_id::text)
      from public.ingredient_location l
      where l.tenant_id = i.tenant_id and l.ingredient_id = i.id
        and (p_all or coalesce(l.location_id = any (p_locations), false))), '[]'))
  from public.ingredient i where i.tenant_id = p_tenant and i.id = p_id
$$;

-- Replaces the purchase units and/or syncs the levels of an ingredient with the checked documents.
create function app.ingredient_write_children(
  p_tenant uuid, p_id uuid, p_base text, p_all boolean, p_locations uuid[], p_doc jsonb, p_units boolean, p_levels boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e jsonb;
begin
  if p_units then
    delete from public.unit_conversion u
    where u.tenant_id = p_tenant and u.ingredient_id = p_id and u.to_unit = p_base;
    for e in select x.value from jsonb_array_elements(p_doc -> 'purchase_units') x loop
      insert into public.unit_conversion (tenant_id, ingredient_id, from_unit, to_unit, factor, is_default_purchase_unit)
      values (p_tenant, p_id, e ->> 'name', p_base, (e ->> 'qty_base')::numeric, (e ->> 'is_default')::boolean);
    end loop;
  end if;
  if p_levels then
    delete from public.ingredient_location l
    where l.tenant_id = p_tenant and l.ingredient_id = p_id
      and (p_all or coalesce(l.location_id = any (p_locations), false))
      and l.location_id::text not in (select x ->> 'location_id' from jsonb_array_elements(p_doc -> 'levels') x);
    for e in select x.value from jsonb_array_elements(p_doc -> 'levels') x loop
      insert into public.ingredient_location (tenant_id, ingredient_id, location_id, storage_area_id, min_qty, max_qty,
                                              tolerance_pct)
      values (p_tenant, p_id, (e ->> 'location_id')::uuid, (e ->> 'storage_area_id')::uuid,
              (e ->> 'min_qty')::numeric, (e ->> 'max_qty')::numeric, (e ->> 'tolerance_pct')::numeric)
      on conflict (tenant_id, ingredient_id, location_id) do update
      set storage_area_id = excluded.storage_area_id, min_qty = excluded.min_qty, max_qty = excluded.max_qty,
          tolerance_pct = excluded.tolerance_pct;
    end loop;
  end if;
end
$$;

-- 23001: a confirmed recipe still in effect uses the ingredient, or the sub-recipe that makes it.
create function app.ingredient_check_unused(p_tenant uuid, p_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (
    select 1 from public.recipe_line rl
    join public.recipe r on r.tenant_id = rl.tenant_id and r.id = rl.recipe_id
    where rl.tenant_id = p_tenant and r.status = 'confirmed'
      and (r.effective_to is null or r.effective_to >= app.business_today())
      and (rl.ingredient_id = p_id
           or rl.sub_recipe_id in (select s.id from public.recipe s
                                   where s.tenant_id = p_tenant and s.produces_ingredient_id = p_id))) then
    raise exception 'ingredient % is used by a recipe in effect', p_id using errcode = '23001';
  end if;
end
$$;

-- 23001: active ingredients are assigned to the storage area.
create function app.storage_area_check_unused(p_tenant uuid, p_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (
    select 1 from public.ingredient_location l
    join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
    where l.tenant_id = p_tenant and l.storage_area_id = p_id and i.is_active) then
    raise exception 'storage area % has ingredients assigned', p_id using errcode = '23001';
  end if;
end
$$;

-- 42501 unless the writer's scope covers every location (what an ingredient is, is the same everywhere).
create function app.ingredient_check_all(p_tenant uuid, p_all boolean, p_locations uuid[]) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.menu_covers_all(p_tenant, p_all, p_locations) then
    raise exception 'an ingredient is the same at every location: a scope over every location is needed'
      using errcode = '42501';
  end if;
end
$$;

-- Ingredients ----------------------------------------------------------------------------------------------

-- POST /v1/ingredients. `p_values` is the contract's IngredientCreate. One audit row `ingredient.created`.
create function app.create_ingredient(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  base text := kept ->> 'base_unit';
  supplier uuid;
  doc jsonb;
begin
  w := app.inventory_writer();
  perform app.inventory_lock(w.tenant_id);
  perform app.ingredient_check_all(w.tenant_id, w.all_locations, w.location_ids);
  if base is null or base not in ('g', 'ml', 'pza') then
    raise exception 'base_unit is g, ml or pza' using errcode = '22023', detail = 'base_unit';
  end if;
  supplier := case when jsonb_typeof(kept -> 'default_supplier_id') = 'string'
                   then (kept ->> 'default_supplier_id')::uuid end;
  perform app.inv_check_supplier(w.tenant_id, supplier);
  doc := jsonb_build_object(
    'purchase_units', app.ingredient_units(coalesce(kept -> 'purchase_units', '[]'), base),
    'levels', app.ingredient_levels(w.tenant_id, w.all_locations, w.location_ids, coalesce(kept -> 'levels', '[]')));
  insert into public.ingredient (tenant_id, name, base_unit, category, default_yield_pct, default_supplier_id)
  values (w.tenant_id, app.floor_name(kept, 'name', 120), base::app.base_unit, app.inv_text(kept, 'category', 120),
          coalesce(app.inv_num(kept, 'yield_pct', 0, 100, true), 100), supplier)
  returning ingredient.id into id;
  perform app.ingredient_write_children(w.tenant_id, id, base, w.all_locations, w.location_ids, doc, true, true);
  perform app.api_audit('ingredient.created', 'ingredient', id, null,
                        app.ingredient_doc(w.tenant_id, id, w.all_locations, w.location_ids), p_request_id);
end
$$;

-- PATCH /v1/ingredients/{id}. A null `category` or `default_supplier_id` clears it. `outcome` 'stale', 'same' (no
-- write, no audit row) or 'changed' (one audit row `ingredient.updated`). `is_active: false` follows the archive rule.
create function app.update_ingredient(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  i public.ingredient;
  keys constant text[] := array['name', 'category', 'purchase_units', 'yield_pct', 'default_supplier_id', 'levels',
                                'is_active'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
  supplier uuid;
  n numeric;
begin
  w := app.inventory_writer();
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  perform app.inventory_lock(w.tenant_id);
  select * into i from public.ingredient x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'ingredient % not found', p_id using errcode = 'P0002';
  end if;
  version := i.version;
  if p_version is not null and p_version <> i.version then
    outcome := 'stale';
    return;
  end if;
  cur := app.ingredient_doc(w.tenant_id, p_id, w.all_locations, w.location_ids);
  nw := cur;
  if p_changes ? 'name' then
    nw := nw || jsonb_build_object('name', app.floor_name(p_changes, 'name', 120));
  end if;
  if p_changes ? 'category' then
    nw := nw || jsonb_build_object('category', app.inv_text(p_changes, 'category', 120));
  end if;
  if p_changes ? 'yield_pct' then
    n := app.inv_num(p_changes, 'yield_pct', 0, 100, true);
    if n is null then
      raise exception 'yield_pct is needed' using errcode = '22023', detail = 'yield_pct';
    end if;
    nw := nw || jsonb_build_object('yield_pct', n);
  end if;
  if p_changes ? 'default_supplier_id' then
    supplier := case when jsonb_typeof(p_changes -> 'default_supplier_id') = 'string'
                     then (p_changes ->> 'default_supplier_id')::uuid end;
    perform app.inv_check_supplier(w.tenant_id, supplier);
    nw := nw || jsonb_build_object('default_supplier_id', supplier);
  end if;
  if p_changes ? 'purchase_units' then
    nw := nw || jsonb_build_object('purchase_units',
                                   app.ingredient_units(p_changes -> 'purchase_units', i.base_unit::text));
  end if;
  if p_changes ? 'levels' then
    nw := nw || jsonb_build_object('levels', app.ingredient_levels(w.tenant_id, w.all_locations, w.location_ids,
                                                                    p_changes -> 'levels'));
  end if;
  if p_changes ? 'is_active' then
    if jsonb_typeof(p_changes -> 'is_active') is distinct from 'boolean' then
      raise exception 'is_active is true or false' using errcode = '22023', detail = 'is_active';
    end if;
    nw := nw || jsonb_build_object('is_active', p_changes -> 'is_active');
  end if;
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;
  if d.now_is ?| array['name', 'category', 'yield_pct', 'default_supplier_id', 'is_active', 'purchase_units'] then
    perform app.ingredient_check_all(w.tenant_id, w.all_locations, w.location_ids);
  end if;
  if i.is_active and not (nw ->> 'is_active')::boolean then
    perform app.ingredient_check_unused(w.tenant_id, p_id);
  end if;
  update public.ingredient x
  set name = nw ->> 'name', category = nw ->> 'category', default_yield_pct = (nw ->> 'yield_pct')::numeric,
      default_supplier_id = (nw ->> 'default_supplier_id')::uuid, is_active = (nw ->> 'is_active')::boolean
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.ingredient_write_children(w.tenant_id, p_id, i.base_unit::text, w.all_locations, w.location_ids, nw,
                                        d.now_is ? 'purchase_units', d.now_is ? 'levels');
  perform app.api_audit('ingredient.updated', 'ingredient', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE /v1/ingredients/{id}: archive. `changed` false when already archived (no audit row). 23001 while a recipe in
-- effect uses it.
create function app.archive_ingredient(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  i public.ingredient;
begin
  w := app.inventory_writer();
  perform app.inventory_lock(w.tenant_id);
  select * into i from public.ingredient x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'ingredient % not found', p_id using errcode = 'P0002';
  end if;
  perform app.ingredient_check_all(w.tenant_id, w.all_locations, w.location_ids);
  changed := i.is_active;
  if not changed then
    return;
  end if;
  perform app.ingredient_check_unused(w.tenant_id, p_id);
  update public.ingredient x set is_active = false where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('ingredient.archived', 'ingredient', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), p_request_id);
end
$$;

-- Storage areas --------------------------------------------------------------------------------------------

-- The kind of the document: one of the enum, else 22023 `kind`; null when absent.
create function app.storage_area_kind(p_values jsonb) returns text
language plpgsql immutable set search_path = ''
as $$
begin
  if not (p_values ? 'kind') then
    return null;
  end if;
  if p_values ->> 'kind' is null or p_values ->> 'kind' not in ('kitchen', 'bar', 'storeroom', 'other') then
    raise exception 'kind is kitchen, bar, storeroom or other' using errcode = '22023', detail = 'kind';
  end if;
  return p_values ->> 'kind';
end
$$;

-- POST /v1/storage-areas. `p_values` is the contract's StorageAreaCreate. 23505 when the location has an area of that
-- name. One audit row `storage_area.created`.
create function app.create_storage_area(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  loc uuid;
begin
  w := app.inventory_writer();
  perform app.inventory_lock(w.tenant_id);
  if jsonb_typeof(kept -> 'location_id') is distinct from 'string' then
    raise exception 'a location is needed' using errcode = '22023', detail = 'location_id';
  end if;
  loc := (kept ->> 'location_id')::uuid;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  insert into public.storage_area (tenant_id, location_id, name, kind, sort_order)
  values (w.tenant_id, loc, app.floor_name(kept, 'name', 120), coalesce(app.storage_area_kind(kept), 'storeroom')::app.storage_area_kind,
          coalesce(app.floor_int(kept, 'sort_order'), 0))
  returning storage_area.id into id;
  perform app.api_audit('storage_area.created', 'storage_area', id, null,
                        (select jsonb_build_object('location_id', x.location_id, 'name', x.name, 'kind', x.kind,
                                                   'sort_order', x.sort_order)
                         from public.storage_area x where x.id = create_storage_area.id), p_request_id);
end
$$;

-- PATCH /v1/storage-areas/{id}. `outcome` 'stale', 'same' or 'changed' (one audit row `storage_area.updated`).
-- Setting is_active to false follows the archive rule (23001).
create function app.update_storage_area(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  a public.storage_area;
  keys constant text[] := array['name', 'kind', 'sort_order', 'is_active'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
begin
  w := app.inventory_writer();
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  perform app.inventory_lock(w.tenant_id);
  select * into a from public.storage_area x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'storage area % not found', p_id using errcode = 'P0002';
  end if;
  version := a.version;
  if p_version is not null and p_version <> a.version then
    outcome := 'stale';
    return;
  end if;
  cur := jsonb_build_object('name', a.name, 'kind', a.kind, 'sort_order', a.sort_order, 'is_active', a.is_active);
  nw := cur;
  if p_changes ? 'name' then
    nw := nw || jsonb_build_object('name', app.floor_name(p_changes, 'name', 120));
  end if;
  if p_changes ? 'kind' then
    nw := nw || jsonb_build_object('kind', app.storage_area_kind(p_changes));
  end if;
  if p_changes ? 'sort_order' then
    nw := nw || jsonb_build_object('sort_order', app.floor_int(p_changes, 'sort_order'));
  end if;
  if p_changes ? 'is_active' then
    if jsonb_typeof(p_changes -> 'is_active') is distinct from 'boolean' then
      raise exception 'is_active is true or false' using errcode = '22023', detail = 'is_active';
    end if;
    nw := nw || jsonb_build_object('is_active', p_changes -> 'is_active');
  end if;
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;
  if a.is_active and not (nw ->> 'is_active')::boolean then
    perform app.storage_area_check_unused(w.tenant_id, p_id);
  end if;
  update public.storage_area x
  set name = nw ->> 'name', kind = (nw ->> 'kind')::app.storage_area_kind, sort_order = (nw ->> 'sort_order')::int,
      is_active = (nw ->> 'is_active')::boolean
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.api_audit('storage_area.updated', 'storage_area', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE /v1/storage-areas/{id}: archive. `changed` false when already archived (no audit row). 23001 while active
-- ingredients are assigned to it.
create function app.archive_storage_area(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  a public.storage_area;
begin
  w := app.inventory_writer();
  perform app.inventory_lock(w.tenant_id);
  select * into a from public.storage_area x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'storage area % not found', p_id using errcode = 'P0002';
  end if;
  changed := a.is_active;
  if not changed then
    return;
  end if;
  perform app.storage_area_check_unused(w.tenant_id, p_id);
  update public.storage_area x set is_active = false where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('storage_area.archived', 'storage_area', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), p_request_id);
end
$$;

revoke all on function
  app.inventory_writer(), app.inventory_lock(uuid), app.unit_factor(uuid, text, text),
  app.inv_num(jsonb, text, numeric, numeric, boolean), app.inv_text(jsonb, text, int),
  app.inv_check_supplier(uuid, uuid), app.ingredient_units(jsonb, text),
  app.ingredient_levels(uuid, boolean, uuid[], jsonb), app.ingredient_doc(uuid, uuid, boolean, uuid[]),
  app.ingredient_write_children(uuid, uuid, text, boolean, uuid[], jsonb, boolean, boolean),
  app.ingredient_check_unused(uuid, uuid), app.storage_area_check_unused(uuid, uuid),
  app.ingredient_check_all(uuid, boolean, uuid[]), app.storage_area_kind(jsonb)
  from public, anon, authenticated, service_role;
revoke all on function
  app.create_ingredient(jsonb, text), app.update_ingredient(uuid, jsonb, int, text),
  app.archive_ingredient(uuid, text),
  app.create_storage_area(jsonb, text), app.update_storage_area(uuid, jsonb, int, text),
  app.archive_storage_area(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.create_ingredient(jsonb, text), app.update_ingredient(uuid, jsonb, int, text),
  app.archive_ingredient(uuid, text),
  app.create_storage_area(jsonb, text), app.update_storage_area(uuid, jsonb, int, text),
  app.archive_storage_area(uuid, text)
  to authenticated;
