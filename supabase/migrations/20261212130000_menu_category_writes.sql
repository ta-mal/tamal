-- TM-154: the back office creates, changes and archives menu categories on the real API
-- (`POST/PATCH/DELETE /v1/menu/categories`), as menu items already are (20261211150000_menu_item_writes.sql).
--
-- Three definers that check the caller with app.menu_writer(): an account session (never a PIN session)
-- with `catalog.write` in its claims and its membership, else 42501 (403). Each change writes one audit
-- row (app.api_audit, with the request id); the same values again write none. The sync_catalog trigger of
-- menu_category moves the devices' cursor (an archived category also records the categories under it and
-- their items).
--
-- Scope: the contract's MenuCategory has no location, so a category made here is every location's and
-- needs a scope over every location; a category of one location (an import's) needs that location.
-- Out of scope or another tenant's: P0002 (404). A value the catalog refuses (an unknown, archived or
-- loop-making parent): 22023 (422), the field in DETAIL. Archiving a category that active items or active
-- subcategories still use: 23001 (409), nothing changes.

-- The parent a category may have: one of the tenant's, active, visible, of every location or of the
-- category's own location, and not the category itself nor one below it (no loop). Walks up with `union`
-- so a loop already in the data ends.
create function app.menu_check_parent(p_tenant uuid, p_self uuid, p_parent uuid, p_location uuid)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (
       select 1 from public.menu_category c
       where c.tenant_id = p_tenant and c.id = p_parent and c.is_active
         and app.can_see_location(c.location_id)
         and (c.location_id is null or c.location_id is not distinct from p_location)) then
    raise exception 'no such parent category' using errcode = '22023', detail = 'parent_id';
  end if;
  if p_self is not null and (
       p_parent = p_self or exists (
         with recursive up (id) as (
           select c.parent_id from public.menu_category c where c.tenant_id = p_tenant and c.id = p_parent
           union
           select c.parent_id from up join public.menu_category c on c.tenant_id = p_tenant and c.id = up.id
         )
         select 1 from up where up.id = p_self)) then
    raise exception 'a category cannot be under itself' using errcode = '22023', detail = 'parent_id';
  end if;
end
$$;

-- 23001: active items or active subcategories still use the category. Items of kind 'modifier' (an
-- import's extras) do not count: they are not menu items to the API or the devices.
-- shortcut: an item created into the category after this archive committed is not refused
-- (app.menu_check_refs is stable and takes no lock), so it can sit in an archived category; close it
-- by locking the category there when it matters.
create function app.menu_check_category_unused(p_tenant uuid, p_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.menu_item i
             where i.tenant_id = p_tenant and i.category_id = p_id and i.is_active and i.kind <> 'modifier')
     or exists (select 1 from public.menu_category c
                where c.tenant_id = p_tenant and c.parent_id = p_id and c.is_active) then
    raise exception 'category % still has active items or subcategories', p_id using errcode = '23001';
  end if;
end
$$;

-- The category the caller may change, locked; P0002 when not there or out of scope, 42501 for one of
-- every location without a scope over every location.
create function app.menu_category_for_write(p_tenant uuid, p_all boolean, p_locations uuid[], p_id uuid)
returns public.menu_category
language plpgsql security definer set search_path = ''
as $$
declare
  cat public.menu_category;
begin
  select * into cat from public.menu_category c
  where c.tenant_id = p_tenant and c.id = p_id and app.can_see_location(c.location_id)
    and (c.location_id is null or p_all or coalesce(c.location_id = any (p_locations), false))
  for no key update;
  if not found then
    raise exception 'menu category % not found', p_id using errcode = 'P0002';
  end if;
  if cat.location_id is null and not app.menu_covers_all(p_tenant, p_all, p_locations) then
    raise exception 'menu category % is every location''s: a scope over every location is needed', p_id
      using errcode = '42501';
  end if;
  return cat;
end
$$;

-- POST /v1/menu/categories. `p_values` is the contract's MenuCategoryCreate. One audit row
-- `menu_category.created`.
create function app.create_menu_category(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
begin
  w := app.menu_writer();
  perform pg_advisory_xact_lock(hashtextextended('menu_category_tree:' || w.tenant_id::text, 0));
  if not app.menu_covers_all(w.tenant_id, w.all_locations, w.location_ids) then
    raise exception 'a category every location shares needs a scope over every location' using errcode = '42501';
  end if;
  if jsonb_typeof(kept -> 'name') is distinct from 'string' then
    raise exception 'a name is needed' using errcode = '22023', detail = 'name';
  end if;
  if kept ? 'sort_order' and jsonb_typeof(kept -> 'sort_order') is distinct from 'number' then
    raise exception 'sort_order must be a number' using errcode = '22023', detail = 'sort_order';
  end if;
  if kept ? 'parent_id' then
    perform app.menu_check_parent(w.tenant_id, null, (kept ->> 'parent_id')::uuid, null);
  end if;
  insert into public.menu_category (tenant_id, name, parent_id, sort_order)
  values (w.tenant_id, kept ->> 'name', (kept ->> 'parent_id')::uuid, coalesce((kept ->> 'sort_order')::int, 0))
  returning menu_category.id into id;
  perform app.api_audit('menu_category.created', 'menu_category', id, null, kept, p_request_id);
end
$$;

-- PATCH /v1/menu/categories/{id}. `p_changes` holds only the fields the request sets (a null parent_id
-- makes it a top category). `outcome` 'stale' (p_version is not the category's), 'same' (no audit row)
-- or 'changed' (one audit row `menu_category.updated` with only what changed). Setting is_active to false
-- follows the archive rule (23001); setting it to true needs an active parent.
create function app.update_menu_category(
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

-- DELETE /v1/menu/categories/{id}: archive. `changed` false when already archived (no audit row); else one
-- audit row `menu_category.archived`. 23001 while active items or subcategories still use it.
create function app.archive_menu_category(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  cat public.menu_category;
begin
  w := app.menu_writer();
  perform pg_advisory_xact_lock(hashtextextended('menu_category_tree:' || w.tenant_id::text, 0));
  cat := app.menu_category_for_write(w.tenant_id, w.all_locations, w.location_ids, p_id);
  -- for update (not no key update): an item inserted into it before now makes this wait
  perform 1 from public.menu_category c where c.tenant_id = w.tenant_id and c.id = p_id for update;
  changed := cat.is_active;
  if not changed then
    return;
  end if;
  perform app.menu_check_category_unused(w.tenant_id, p_id);
  update public.menu_category c set is_active = false where c.tenant_id = w.tenant_id and c.id = p_id;
  perform app.api_audit('menu_category.archived', 'menu_category', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false),
                        p_request_id);
end
$$;

revoke all on function
  app.menu_check_parent(uuid, uuid, uuid, uuid), app.menu_check_category_unused(uuid, uuid),
  app.menu_category_for_write(uuid, boolean, uuid[], uuid)
  from public, anon, authenticated, service_role;
revoke all on function
  app.create_menu_category(jsonb, text), app.update_menu_category(uuid, jsonb, int, text),
  app.archive_menu_category(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.create_menu_category(jsonb, text), app.update_menu_category(uuid, jsonb, int, text),
  app.archive_menu_category(uuid, text)
  to authenticated;
