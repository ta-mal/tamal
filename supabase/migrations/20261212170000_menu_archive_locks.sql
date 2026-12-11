-- #554: archiving a menu category or a modifier group never leaves an active item under it, whatever two
-- people do at the same moment. Closes the `shortcut:` notes of 20261212130000_menu_category_writes.sql
-- and 20261212140000_modifier_group_writes.sql.
--
-- An item joins a category through menu_item.category_id and a group through menu_item_modifier_group;
-- both foreign keys take `for key share` on the category or group row. An archive reads "no active item
-- uses it" and then sets is_active to false:
--
-- 1. The item first. `PATCH is_active=false` took `for no key update`, which does not wait for the item's
--    key share, so it missed an item not yet committed and archived the category over it. It now takes
--    `for update` as the DELETE does (and as update_modifier_group already does since #553): it waits for
--    the item's write to commit, and its check then sees the item (23001, 409).
-- 2. The archive first. The item write read is_active without a lock, so it saw the category or group
--    still active, then waited only at its foreign key and stored the item once the archive committed.
--    app.menu_check_refs now takes `for key share` on the category and the groups before it reads their
--    flag: it waits for the archive to commit and then reads it archived (22023, 422, the same answer as
--    when the archive committed before the item write began). Taking a lock makes it volatile, so each of
--    its statements reads what committed before it (a stable function would keep its first snapshot).
--
-- Both sides now conflict (`for update` against `for key share`), so one waits for the other and never
-- both pass. No lock order changes elsewhere: an archive holds only its own row, an item write holds its
-- item and then shares the category and its groups (in id order).
--
-- TODO: #559 an item turned back on (is_active true, category_id unchanged) is not checked against its
-- category, so it can be active in an archived category; check and lock the current category there.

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
  if p_values ->> 'station_id' is not null and (p_place is null or not exists (
       select 1 from public.prep_station st
       where st.tenant_id = p_tenant and st.id = (p_values ->> 'station_id')::uuid
         and st.location_id = p_place and st.is_active)) then
    raise exception 'no such station at the location' using errcode = '22023', detail = 'station_id';
  end if;
end
$$;

-- As in 20261212130000_menu_category_writes.sql, with `for update` before the archive rule's check.
create or replace function app.update_menu_category(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  cat public.menu_category;
  keys constant text[] := array['name', 'parent_id', 'sort_order', 'is_active'];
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
                            'is_active', cat.is_active);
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
    is_active = case when now_is ? 'is_active' then (p_changes ->> 'is_active')::boolean else c.is_active end
  where c.tenant_id = w.tenant_id and c.id = p_id
  returning c.version into version;
  perform app.api_audit('menu_category.updated', 'menu_category', p_id, was, now_is, p_request_id);
  outcome := 'changed';
end
$$;
