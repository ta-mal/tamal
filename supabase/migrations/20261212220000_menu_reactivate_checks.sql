-- #559: an archived menu item is turned back on only under an active category, active modifier groups and
-- active stations, whatever two people do at the same moment. Closes the `# TODO: #559` of
-- 20261212200000_menu_archive_locks.sql and the station `shortcut:` of 20261212150000_floor_station_writes.sql
-- (merged migrations are not edited).
--
-- An archive leaves an item's category, group links and station routes as they were. app.update_menu_item
-- checked a category, a group or a station only when the request named it, so `PATCH {"is_active": true}`
-- turned an item back on in an archived category (it then silently disappears from the POS snapshot), with a
-- link to an archived group (it silently loses those modifiers on the devices) or routed to an archived
-- station. A request that turns is_active from false to true is now checked against what the item will have:
--
-- - its category, unless the request sends `category_id` (app.menu_check_refs checks that one): archived is
--   22023 (422) `category_id`;
-- - its groups, unless the request sends `modifier_group_ids`: a link to an archived group is 22023
--   `modifier_group_ids`. Decision (proposed): refuse, as for the category. The back office never shows an
--   archived group on an item, so the way out is in the same request: the list sent with the reactivation is
--   the item's whole list, and links to groups not in it go, archived ones included (the audit's `before`
--   then names them). A reactivation without a list never drops a link on its own;
-- - its stations at every location, after the request's own station changes: an archived one is 22023
--   `station_id` (the way out: `station_id` for that location in the same request, or null).
--
-- No new text: the route answers its `422 validation_error` with the field in `details`, as for a category,
-- group or station the request names (contract section 3). Nothing changes when refused.
--
-- Locks, as #554 (20261212200000): `for key share` on the category, the groups (in id order) and the stations
-- (in id order) before their flag is read. Each archive takes `for update` on its row before its "still in
-- use" check, so the two wait for each other: an archive first makes the reactivation read it archived
-- (22023); a reactivation first makes the archive see the active item (23001). An item write that routes an
-- item to a station now locks the station the same way in app.menu_check_refs (the station race of the
-- floor migration's `shortcut:`). Lock order: the item, then its category, groups and stations, as before.

create or replace function app.menu_check_refs(p_tenant uuid, p_values jsonb, p_place uuid, p_item_location uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  groups uuid[];
begin
  if p_values ? 'name' and jsonb_typeof(p_values -> 'name') is distinct from 'string' then
    raise exception 'a name is needed' using errcode = '22023', detail = 'name';
  end if;
  -- A category of one location only for that location's own item.
  if p_values ? 'category_id' then
    -- key share before the flag is read: an archive of the category (for update) and this write wait for
    -- each other, and the check below reads what the archive committed. Only a category the check could
    -- accept is locked, so a writer never waits on (or learns of) one outside its locations.
    perform 1 from public.menu_category mc
    where mc.tenant_id = p_tenant and mc.id = (p_values ->> 'category_id')::uuid
      and app.can_see_location(mc.location_id)
      and (mc.location_id is null or mc.location_id is not distinct from p_item_location)
    for key share;
    if not exists (
         select 1 from public.menu_category mc
         where mc.tenant_id = p_tenant and mc.id = (p_values ->> 'category_id')::uuid and mc.is_active
           and app.can_see_location(mc.location_id)
           and (mc.location_id is null or mc.location_id is not distinct from p_item_location)) then
      raise exception 'no such category' using errcode = '22023', detail = 'category_id';
    end if;
  end if;
  if p_values ? 'kind' and coalesce(p_values ->> 'kind', '') not in ('dish', 'drink', 'combo', 'other') then
    raise exception 'no such kind' using errcode = '22023', detail = 'kind';
  end if;
  if p_values ? 'modifier_group_ids' then
    if jsonb_typeof(p_values -> 'modifier_group_ids') is distinct from 'array' then
      raise exception 'a list of groups is needed' using errcode = '22023', detail = 'modifier_group_ids';
    end if;
    groups := array(select g::uuid from jsonb_array_elements_text(p_values -> 'modifier_group_ids') g);
    -- key share, in id order, before the flags are read: as the category above
    perform 1 from public.modifier_group mg
    where mg.tenant_id = p_tenant and mg.id = any (groups)
    order by mg.id
    for key share;
    if cardinality(groups) <> (select count(distinct g) from unnest(groups) g) or exists (
         select 1 from unnest(groups) g
         where not exists (select 1 from public.modifier_group mg
                           where mg.tenant_id = p_tenant and mg.id = g and mg.is_active)) then
      raise exception 'no such group, or one twice' using errcode = '22023', detail = 'modifier_group_ids';
    end if;
  end if;
  if p_values ? 'price' and (jsonb_typeof(p_values -> 'price') is distinct from 'number'
                             or (p_values ->> 'price')::numeric < 0
                             or (p_values ->> 'price')::numeric <> trunc((p_values ->> 'price')::numeric)) then
    raise exception 'a price in centavos is needed' using errcode = '22023', detail = 'price';
  end if;
  if p_values ? 'tax_rate' and p_values ->> 'tax_rate' is not null
     and (p_values ->> 'tax_rate') !~ '^[0-9](\.[0-9]{1,4})?$' then
    raise exception 'a tax rate such as "0.16" is needed' using errcode = '22023', detail = 'tax_rate';
  end if;
  if p_values ->> 'station_id' is not null and p_place is not null then
    -- #559: key share before the flag is read, as the category above: an archive of the station (for update)
    -- and this write wait for each other. Only a station of the write's location (one in its scope).
    perform 1 from public.prep_station st
    where st.tenant_id = p_tenant and st.id = (p_values ->> 'station_id')::uuid and st.location_id = p_place
    for key share;
  end if;
  if p_values ->> 'station_id' is not null and (p_place is null or not exists (
       select 1 from public.prep_station st
       where st.tenant_id = p_tenant and st.id = (p_values ->> 'station_id')::uuid
         and st.location_id = p_place and st.is_active)) then
    raise exception 'no such station at the location' using errcode = '22023', detail = 'station_id';
  end if;
end
$$;

-- #559: an item being turned back on keeps no archived category, group or station (see the header). Called by
-- app.update_menu_item after the request's own station changes and before its group changes; the category and
-- groups the request sends were checked (and locked) by app.menu_check_refs. Locks what it reads (volatile).
create function app.menu_check_reactivation(p_tenant uuid, p_item uuid, p_category uuid, p_changes jsonb)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not (p_changes ? 'category_id') and p_category is not null then
    -- the item's own category: the caller already may write the item, so no location filter is needed here
    perform 1 from public.menu_category mc where mc.tenant_id = p_tenant and mc.id = p_category for key share;
    if not exists (select 1 from public.menu_category mc
                   where mc.tenant_id = p_tenant and mc.id = p_category and mc.is_active) then
      raise exception 'the item''s category is archived' using errcode = '22023', detail = 'category_id';
    end if;
  end if;
  if not (p_changes ? 'modifier_group_ids') then
    perform 1 from public.modifier_group g
    where g.tenant_id = p_tenant
      and g.id in (select l.group_id from public.menu_item_modifier_group l
                   where l.tenant_id = p_tenant and l.menu_item_id = p_item)
    order by g.id
    for key share;
    if exists (select 1 from public.menu_item_modifier_group l
               join public.modifier_group g on g.tenant_id = l.tenant_id and g.id = l.group_id
               where l.tenant_id = p_tenant and l.menu_item_id = p_item and not g.is_active) then
      raise exception 'the item is linked to an archived group' using errcode = '22023', detail = 'modifier_group_ids';
    end if;
  end if;
  perform 1 from public.prep_station st
  where st.tenant_id = p_tenant
    and st.id in (select l.station_id from public.menu_item_location l
                  where l.tenant_id = p_tenant and l.menu_item_id = p_item)
  order by st.id
  for key share;
  if exists (select 1 from public.menu_item_location l
             join public.prep_station st on st.tenant_id = l.tenant_id and st.id = l.station_id
             where l.tenant_id = p_tenant and l.menu_item_id = p_item and not st.is_active) then
    raise exception 'the item is routed to an archived station' using errcode = '22023', detail = 'station_id';
  end if;
end
$$;

revoke all on function app.menu_check_reactivation(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;

-- As in 20261211190000_menu_min_weight.sql, with the #559 lines marked.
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
  perform app.menu_check_refs(w.tenant_id, p_changes, places[1], item.location_id);
  -- #559: turned from archived to active
  reactivating := not item.is_active and coalesce(p_changes -> 'is_active' = 'true'::jsonb, false);

  cur := jsonb_build_object(
    'name', item.name, 'short_name', item.short_name, 'category_id', item.category_id,
    'kind', item.kind, 'sku', item.sku, 'sort_order', item.sort_order, 'is_active', item.is_active,
    'open_price', item.open_price, 'sold_by_weight', item.sold_by_weight,
    'min_weight_kg', trim_scale(item.min_weight_kg)::text,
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
                         else i.min_weight_kg end
  where i.tenant_id = w.tenant_id and i.id = p_item_id
  returning i.version into version;
  perform app.api_audit('menu_item.updated', 'menu_item', p_item_id, was, now_is, p_request_id);
  outcome := 'changed';
end
$$;
