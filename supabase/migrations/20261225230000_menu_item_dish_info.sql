-- #1544 (proposed, the recommended default; ERMO had not answered): what a dish has and its allergens
-- (contract v0.102.0).
--
-- A waiter asked "¿trae cacahuate?" could not find out in the POS. The menu item now says it:
--
-- 1. `menu_item.description`: what the dish has, as the restaurant writes it for the staff; 1 to 240
--    characters, not blank; null: none. `menu_item.allergens`: the allergens the restaurant says it
--    contains, from the fixed set of `tamal_contracts.catalog.Allergen`, once each, in that set's order
--    (the write below keeps them so). Empty: the restaurant has not said (never "contains none").
-- 2. The menu write routes set them: app.update_menu_item (a null clears the description; `[]` clears
--    the allergens) and app.create_menu_item. The functions below are those of
--    20261224140000_food_cost_target_per_category.sql (update) and 20261216100000_menu_item_min_price.sql
--    (create, check_values) with only the #1544 lines added (marked).
-- 3. The reads (the back office's and a device's snapshot and pull) take both columns from the row:
--    `mermia_api.pos.documents` (no SQL function changes).

-- 1. The columns ---------------------------------------------------------------------------------------
alter table public.menu_item
  add column description text
    constraint menu_item_description_length check (char_length(description) <= 240),
  -- description_not_blank is the repo's blank-text rule (app.add_text_checks)
  add constraint description_not_blank
    check (description is null or description ~ '[^\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]'),
  add column allergens text[] not null default '{}'
    constraint menu_item_allergens_set
    check (allergens <@ array['peanut', 'tree_nuts', 'milk', 'egg', 'gluten', 'soy', 'fish', 'shellfish',
                              'sesame', 'mustard', 'celery', 'sulfites']::text[]
           and cardinality(allergens) <= 12
           and array_position(allergens, null) is null);

-- 2. The write -----------------------------------------------------------------------------------------
-- The allergens of a body, checked and kept once each in the set's order. A JSON array of strings, each
-- one of the set; 22023 with the field in DETAIL otherwise (a null too: `[]` clears them). A body
-- without the key comes back as it was. Only the definers below call it.
create function app.menu_allergens(p_values jsonb) returns jsonb
language plpgsql immutable security definer set search_path = ''
as $$
declare
  allowed constant text[] := array['peanut', 'tree_nuts', 'milk', 'egg', 'gluten', 'soy', 'fish',
                                   'shellfish', 'sesame', 'mustard', 'celery', 'sulfites'];
  given jsonb := p_values -> 'allergens';
begin
  if not p_values ? 'allergens' then
    return p_values;
  end if;
  if jsonb_typeof(given) is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(given) e
                where jsonb_typeof(e) <> 'string' or not ((e #>> '{}') = any (allowed))) then
    raise exception 'allergens are a list of the known allergens' using errcode = '22023', detail = 'allergens';
  end if;
  return jsonb_set(p_values, '{allergens}',
                   (select coalesce(jsonb_agg(to_jsonb(a) order by n), '[]'::jsonb)
                    from unnest(allowed) with ordinality u(a, n)
                    where given ? a));
end
$$;
revoke all on function app.menu_allergens(jsonb) from public, anon, authenticated, service_role;

create or replace function app.menu_check_values(p_values jsonb) returns void
language plpgsql immutable security definer set search_path = ''
as $$
declare
  key text;
  wanted text;
begin
  for key, wanted in
    select * from (values ('name', 'string'), ('short_name', 'string?'), ('category_id', 'string'),
                          ('kind', 'string'), ('sku', 'string?'), ('sort_order', 'number'),
                          ('is_active', 'boolean'), ('open_price', 'boolean'), ('sold_by_weight', 'boolean'),
                          ('min_weight_kg', 'string?'), ('min_price', 'number?'),
                          ('description', 'string?'), -- #1544
                          ('modifier_group_ids', 'array'), ('price', 'number'), ('tax_rate', 'string?'),
                          ('station_id', 'string?'), ('is_available', 'boolean')) t(k, w)
  loop
    if p_values ? key and jsonb_typeof(p_values -> key) is distinct from rtrim(wanted, '?')
       and not (wanted like '%?' and jsonb_typeof(p_values -> key) = 'null') then
      raise exception 'field % must be a %', key, rtrim(wanted, '?') using errcode = '22023', detail = key;
    end if;
  end loop;
end
$$;

-- As in 20261224140000_food_cost_target_per_category.sql, with the #1544 lines marked.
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
                                     'description', 'allergens', -- #1544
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
  p_changes := app.menu_allergens(p_changes); -- #1544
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
    'description', item.description, 'allergens', to_jsonb(item.allergens), -- #1544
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
                                else i.target_food_cost_pct end, -- TM-1236
    description = case when now_is ? 'description' then p_changes ->> 'description'
                       else i.description end, -- #1544
    allergens = case when now_is ? 'allergens'
                     then array(select jsonb_array_elements_text(p_changes -> 'allergens'))
                     else i.allergens end -- #1544
  where i.tenant_id = w.tenant_id and i.id = p_item_id
  returning i.version into version;
  perform app.api_audit('menu_item.updated', 'menu_item', p_item_id, was, now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- As in 20261216100000_menu_item_min_price.sql, with the #1544 lines marked.
create or replace function app.create_menu_item(
  p_item jsonb, p_location_id uuid, p_request_id text default null, out id uuid
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  places uuid[];
  place uuid;
  kept jsonb;
begin
  w := app.menu_writer();
  if p_location_id is null then
    if not app.menu_covers_all(w.tenant_id, w.all_locations, w.location_ids) then
      raise exception 'an item every location sells needs a scope over every location' using errcode = '42501';
    end if;
    places := array(select l.id from public.location l where l.tenant_id = w.tenant_id order by l.id);
  elsif app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, p_location_id) then
    places := array[p_location_id];
  else
    raise exception 'location % not found', p_location_id using errcode = 'P0002';
  end if;
  kept := jsonb_strip_nulls(p_item - 'location_id');
  if kept ? 'is_active' or kept ? 'is_available' then
    raise exception 'a new item is active and available' using errcode = '22023';
  end if;
  if not (kept ? 'name' and kept ? 'category_id' and kept ? 'price') then
    raise exception 'a name, a category and a price are needed' using errcode = '22023',
      detail = case when not kept ? 'name' then 'name' when not kept ? 'category_id' then 'category_id'
                    else 'price' end;
  end if;
  if kept ? 'station_id' and cardinality(places) <> 1 then
    raise exception 'a station is at one location' using errcode = '22023', detail = 'station_id';
  end if;
  perform app.menu_check_values(kept);
  kept := app.menu_min_weight(kept);
  kept := app.menu_min_price(kept); -- #750
  kept := app.menu_allergens(kept); -- #1544
  perform app.menu_check_refs(w.tenant_id, kept, places[1], p_location_id);

  insert into public.menu_item (tenant_id, location_id, name, short_name, category_id, kind, sku,
                                sort_order, open_price, sold_by_weight, min_weight_kg, min_price,
                                description, allergens) -- #1544
  values (w.tenant_id, p_location_id, kept ->> 'name', kept ->> 'short_name', (kept ->> 'category_id')::uuid,
          coalesce(kept ->> 'kind', 'dish')::app.menu_item_kind, kept ->> 'sku',
          coalesce((kept ->> 'sort_order')::int, 0), coalesce((kept ->> 'open_price')::boolean, false),
          coalesce((kept ->> 'sold_by_weight')::boolean, false), (kept ->> 'min_weight_kg')::numeric,
          (kept ->> 'min_price')::bigint,
          kept ->> 'description', -- #1544
          coalesce(array(select jsonb_array_elements_text(kept -> 'allergens')), '{}')) -- #1544
  returning menu_item.id into id;
  if kept ? 'modifier_group_ids' then
    perform app.menu_set_groups(w.tenant_id, id, kept -> 'modifier_group_ids');
  end if;
  foreach place in array places loop
    perform app.menu_set_place(w.tenant_id, id, place, kept - 'is_available');
  end loop;
  perform app.api_audit('menu_item.created', 'menu_item', id, null,
                        kept || jsonb_build_object('location_id', p_location_id), p_request_id);
end
$$;
