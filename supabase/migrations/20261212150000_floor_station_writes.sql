-- TM-156: the back office creates, changes and archives dining areas, tables and prep stations on the real
-- API (`/v1/floor/areas`, `/v1/floor/tables`, `/v1/stations`), as menu categories and modifier groups already
-- are (20261212130000_menu_category_writes.sql, 20261212140000_modifier_group_writes.sql).
--
-- Nine definers that check the caller with app.menu_writer() (an account session with `catalog.write`, in its
-- claims and its membership, else 42501 = 403). The three kinds belong to one location: a row of a location
-- outside the caller's scope is P0002 (404), as is another tenant's. Each change writes one audit row
-- (app.api_audit, with the request id; before/after hold only what changed); the same values again write none.
-- The sync_catalog triggers of dining_area, dining_table and prep_station already move the devices' cursor.
--
-- Rules: a value the catalog refuses is 22023 (422, the field in DETAIL); a table label is unique among the
-- ACTIVE tables of a location (23505, 409; an archived table frees it); a table moves only to an area of its
-- own location (22023 `area_id`), active when the table is. In use (23001, 409, nothing changes): an area with
-- active tables, a table with an open order, a station that active menu items are routed to. Archiving by
-- DELETE and by `is_active: false` run the same checks under the same locks: one advisory lock per tenant for
-- all floor writes, and the row `for update` (not `no key update`) so it also waits for the KEY SHARE of a
-- foreign key (a table inserted into the area, a menu_item_location pointed at the station).
--
-- shortcut: pos_order.table_id has no foreign key (a device sends it as it is), so an order a device opens at
-- a table after the archive's check but before it commits is not refused; close it with a lock if it matters.
-- shortcut: a menu item write that routes an item to a station reads the station's flag without a lock
-- (app.menu_check_refs is stable), so one racing the archive can leave an item on an archived station.

-- A text field of the document: a string, not blank, at most p_max characters; returned trimmed.
create function app.floor_name(p_values jsonb, p_key text, p_max int) returns text
language plpgsql immutable set search_path = ''
as $$
begin
  if jsonb_typeof(p_values -> p_key) is distinct from 'string' or btrim(p_values ->> p_key) = ''
     or char_length(btrim(p_values ->> p_key)) > p_max then
    raise exception '% is needed (at most % characters)', p_key, p_max using errcode = '22023', detail = p_key;
  end if;
  return btrim(p_values ->> p_key);
end
$$;

-- An integer field of the document, at least p_min; null when the key is not there.
create function app.floor_int(p_values jsonb, p_key text, p_min int default null) returns int
language plpgsql immutable set search_path = ''
as $$
declare
  n numeric;
begin
  if not (p_values ? p_key) then
    return null;
  end if;
  if jsonb_typeof(p_values -> p_key) is distinct from 'number' then
    raise exception '% must be a whole number', p_key using errcode = '22023', detail = p_key;
  end if;
  n := (p_values ->> p_key)::numeric;
  if n <> trunc(n) or n not between -2147483648 and 2147483647 or n < coalesce(p_min, -2147483648) then
    raise exception '% is out of range', p_key using errcode = '22023', detail = p_key;
  end if;
  return n::int;
end
$$;

-- The fields of p_new that differ from p_cur, as they were and as they are.
create function app.floor_diff(p_cur jsonb, p_new jsonb, out was jsonb, out now_is jsonb)
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_object_agg(k, p_cur -> k), '{}'), coalesce(jsonb_object_agg(k, p_new -> k), '{}')
  from jsonb_object_keys(p_new) k where (p_cur -> k) is distinct from (p_new -> k)
$$;

-- Serializes the floor writes of a tenant.
create function app.floor_lock(p_tenant uuid) returns void
language sql security definer set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('floor:' || p_tenant::text, 0)) $$;

-- P0002 unless the location is the tenant's, visible and in the writer's scope.
create function app.floor_check_scope(p_tenant uuid, p_all boolean, p_locations uuid[], p_location uuid)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.menu_in_scope(p_tenant, p_all, p_locations, p_location) then
    raise exception 'location % not found', p_location using errcode = 'P0002';
  end if;
end
$$;

-- The area a new table goes in, share-locked: the tenant's (else 22023 `area_id`), in the writer's scope
-- (else P0002), active (else 22023 `area_id`).
create function app.floor_target_area(p_tenant uuid, p_all boolean, p_locations uuid[], p_area uuid)
returns public.dining_area
language plpgsql security definer set search_path = ''
as $$
declare
  a public.dining_area;
begin
  select * into a from public.dining_area x where x.tenant_id = p_tenant and x.id = p_area for share;
  if not found then
    raise exception 'no such area' using errcode = '22023', detail = 'area_id';
  end if;
  perform app.floor_check_scope(p_tenant, p_all, p_locations, a.location_id);
  if not a.is_active then
    raise exception 'the area is archived' using errcode = '22023', detail = 'area_id';
  end if;
  return a;
end
$$;

-- 23505: another ACTIVE table of the location has the label.
create function app.floor_check_label(p_tenant uuid, p_location uuid, p_label text, p_self uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.dining_table t
             where t.tenant_id = p_tenant and t.location_id = p_location and t.is_active
               and t.label = p_label and t.id is distinct from p_self) then
    raise exception 'table label % is taken in this location', p_label using errcode = '23505';
  end if;
end
$$;

-- 23001: the area still has active tables.
create function app.floor_check_area_unused(p_tenant uuid, p_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.dining_table t where t.tenant_id = p_tenant and t.area_id = p_id and t.is_active) then
    raise exception 'area % still has active tables', p_id using errcode = '23001';
  end if;
end
$$;

-- 23001: the table has an open order (status 'open' and not merged into another, as the pull and the push
-- count an order still being served).
create function app.floor_check_table_closed(p_tenant uuid, p_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.pos_order o
             where o.tenant_id = p_tenant and o.table_id = p_id and o.status = 'open'
               and o.merged_into_order_id is null) then
    raise exception 'table % has an open order', p_id using errcode = '23001';
  end if;
end
$$;

-- 23001: active menu items are routed to the station. Items of kind 'modifier' (an import's extras) are not
-- menu items to the API.
create function app.floor_check_station_unused(p_tenant uuid, p_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.menu_item_location ml
             join public.menu_item i on i.tenant_id = ml.tenant_id and i.id = ml.menu_item_id
             where ml.tenant_id = p_tenant and ml.station_id = p_id and i.is_active and i.kind <> 'modifier') then
    raise exception 'station % still has active menu items', p_id using errcode = '23001';
  end if;
end
$$;

-- Areas ----------------------------------------------------------------------------------------------------

-- POST /v1/floor/areas. `p_values` is the contract's AreaCreate. One audit row `dining_area.created`.
create function app.create_dining_area(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  loc uuid;
begin
  w := app.menu_writer();
  perform app.floor_lock(w.tenant_id);
  if jsonb_typeof(kept -> 'location_id') is distinct from 'string' then
    raise exception 'a location is needed' using errcode = '22023', detail = 'location_id';
  end if;
  loc := (kept ->> 'location_id')::uuid;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  insert into public.dining_area (tenant_id, location_id, name, sort_order)
  values (w.tenant_id, loc, app.floor_name(kept, 'name', 120), coalesce(app.floor_int(kept, 'sort_order'), 0))
  returning dining_area.id into id;
  perform app.api_audit('dining_area.created', 'dining_area', id, null, kept, p_request_id);
end
$$;

-- PATCH /v1/floor/areas/{id}. `outcome` 'stale', 'same' (no write, no audit row) or 'changed' (one audit row
-- `dining_area.updated`). Setting is_active to false follows the archive rule (23001).
create function app.update_dining_area(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  a public.dining_area;
  keys constant text[] := array['name', 'sort_order', 'is_active'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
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
  perform app.floor_lock(w.tenant_id);
  select * into a from public.dining_area x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'area % not found', p_id using errcode = 'P0002';
  end if;
  version := a.version;
  if p_version is not null and p_version <> a.version then
    outcome := 'stale';
    return;
  end if;
  cur := jsonb_build_object('name', a.name, 'sort_order', a.sort_order, 'is_active', a.is_active);
  nw := cur;
  if p_changes ? 'name' then
    nw := nw || jsonb_build_object('name', app.floor_name(p_changes, 'name', 120));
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
    perform app.floor_check_area_unused(w.tenant_id, p_id);
  end if;
  update public.dining_area x
  set name = nw ->> 'name', sort_order = (nw ->> 'sort_order')::int, is_active = (nw ->> 'is_active')::boolean
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.api_audit('dining_area.updated', 'dining_area', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE /v1/floor/areas/{id}: archive. `changed` false when already archived (no audit row). 23001 while it
-- has active tables.
create function app.archive_dining_area(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  a public.dining_area;
begin
  w := app.menu_writer();
  perform app.floor_lock(w.tenant_id);
  select * into a from public.dining_area x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'area % not found', p_id using errcode = 'P0002';
  end if;
  changed := a.is_active;
  if not changed then
    return;
  end if;
  perform app.floor_check_area_unused(w.tenant_id, p_id);
  update public.dining_area x set is_active = false where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('dining_area.archived', 'dining_area', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), p_request_id);
end
$$;

-- Tables ---------------------------------------------------------------------------------------------------

-- POST /v1/floor/tables. `p_values` is the contract's TableCreate; the table is in its area's location.
-- One audit row `dining_table.created`.
create function app.create_dining_table(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  a public.dining_area;
  lbl text;
begin
  w := app.menu_writer();
  perform app.floor_lock(w.tenant_id);
  if jsonb_typeof(kept -> 'area_id') is distinct from 'string' then
    raise exception 'an area is needed' using errcode = '22023', detail = 'area_id';
  end if;
  a := app.floor_target_area(w.tenant_id, w.all_locations, w.location_ids, (kept ->> 'area_id')::uuid);
  lbl := app.floor_name(kept, 'label', 20);
  perform app.floor_int(kept, 'seats', 1);
  perform app.floor_check_label(w.tenant_id, a.location_id, lbl, null);
  insert into public.dining_table (tenant_id, location_id, area_id, label, seats, sort_order)
  values (w.tenant_id, a.location_id, a.id, lbl, app.floor_int(kept, 'seats', 1),
          coalesce(app.floor_int(kept, 'sort_order'), 0))
  returning dining_table.id into id;
  perform app.api_audit('dining_table.created', 'dining_table', id, null, kept, p_request_id);
end
$$;

-- PATCH /v1/floor/tables/{id}. A null `seats` clears it. `outcome` 'stale', 'same' or 'changed' (one audit
-- row `dining_table.updated`). Moving to another area stays in the table's location (22023 `area_id`); a
-- label taken by another active table is 23505; archiving follows the archive rule (23001).
create function app.update_dining_table(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  t public.dining_table;
  a public.dining_area;
  keys constant text[] := array['area_id', 'label', 'seats', 'sort_order', 'is_active'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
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
  perform app.floor_lock(w.tenant_id);
  select * into t from public.dining_table x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'table % not found', p_id using errcode = 'P0002';
  end if;
  version := t.version;
  if p_version is not null and p_version <> t.version then
    outcome := 'stale';
    return;
  end if;
  cur := jsonb_build_object('area_id', t.area_id, 'label', t.label, 'seats', t.seats,
                            'sort_order', t.sort_order, 'is_active', t.is_active);
  nw := cur;
  if p_changes ? 'area_id' then
    if jsonb_typeof(p_changes -> 'area_id') is distinct from 'string' then
      raise exception 'area_id is an id' using errcode = '22023', detail = 'area_id';
    end if;
    nw := nw || jsonb_build_object('area_id', p_changes -> 'area_id');
  end if;
  if p_changes ? 'label' then
    nw := nw || jsonb_build_object('label', app.floor_name(p_changes, 'label', 20));
  end if;
  if p_changes ? 'seats' then
    nw := nw || jsonb_build_object('seats',
            case when jsonb_typeof(p_changes -> 'seats') = 'null' then null else app.floor_int(p_changes, 'seats', 1) end);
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
  if d.now_is ?| array['area_id', 'is_active'] then
    -- the area (share-locked): of the table's own location, and active when the table is
    select * into a from public.dining_area x
    where x.tenant_id = w.tenant_id and x.id = (nw ->> 'area_id')::uuid for share;
    if not found or a.location_id <> t.location_id or ((nw ->> 'is_active')::boolean and not a.is_active) then
      raise exception 'the area must be an active one of this location' using errcode = '22023', detail = 'area_id';
    end if;
  end if;
  if (nw ->> 'is_active')::boolean and d.now_is ?| array['label', 'is_active'] then
    perform app.floor_check_label(w.tenant_id, t.location_id, nw ->> 'label', p_id);
  end if;
  if t.is_active and not (nw ->> 'is_active')::boolean then
    perform app.floor_check_table_closed(w.tenant_id, p_id);
  end if;
  update public.dining_table x
  set area_id = (nw ->> 'area_id')::uuid, label = nw ->> 'label', seats = (nw ->> 'seats')::int,
      sort_order = (nw ->> 'sort_order')::int, is_active = (nw ->> 'is_active')::boolean
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.api_audit('dining_table.updated', 'dining_table', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE /v1/floor/tables/{id}: archive. `changed` false when already archived (no audit row). 23001 while it
-- has an open order.
create function app.archive_dining_table(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  t public.dining_table;
begin
  w := app.menu_writer();
  perform app.floor_lock(w.tenant_id);
  select * into t from public.dining_table x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'table % not found', p_id using errcode = 'P0002';
  end if;
  changed := t.is_active;
  if not changed then
    return;
  end if;
  perform app.floor_check_table_closed(w.tenant_id, p_id);
  update public.dining_table x set is_active = false where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('dining_table.archived', 'dining_table', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), p_request_id);
end
$$;

-- Stations -------------------------------------------------------------------------------------------------

-- POST /v1/stations. `p_values` is the contract's StationCreate. One audit row `prep_station.created`.
create function app.create_prep_station(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  loc uuid;
begin
  w := app.menu_writer();
  perform app.floor_lock(w.tenant_id);
  if jsonb_typeof(kept -> 'location_id') is distinct from 'string' then
    raise exception 'a location is needed' using errcode = '22023', detail = 'location_id';
  end if;
  loc := (kept ->> 'location_id')::uuid;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  if kept ? 'kind' and (jsonb_typeof(kept -> 'kind') is distinct from 'string'
                        or kept ->> 'kind' not in ('kitchen', 'bar', 'other')) then
    raise exception 'kind is kitchen, bar or other' using errcode = '22023', detail = 'kind';
  end if;
  insert into public.prep_station (tenant_id, location_id, name, kind)
  values (w.tenant_id, loc, app.floor_name(kept, 'name', 120),
          coalesce(kept ->> 'kind', 'kitchen')::app.station_kind)
  returning prep_station.id into id;
  perform app.api_audit('prep_station.created', 'prep_station', id, null, kept, p_request_id);
end
$$;

-- PATCH /v1/stations/{id}. `outcome` 'stale', 'same' or 'changed' (one audit row `prep_station.updated`).
-- Setting is_active to false follows the archive rule (23001).
create function app.update_prep_station(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  s public.prep_station;
  keys constant text[] := array['name', 'kind', 'is_active'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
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
  perform app.floor_lock(w.tenant_id);
  select * into s from public.prep_station x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'station % not found', p_id using errcode = 'P0002';
  end if;
  version := s.version;
  if p_version is not null and p_version <> s.version then
    outcome := 'stale';
    return;
  end if;
  cur := jsonb_build_object('name', s.name, 'kind', s.kind, 'is_active', s.is_active);
  nw := cur;
  if p_changes ? 'name' then
    nw := nw || jsonb_build_object('name', app.floor_name(p_changes, 'name', 120));
  end if;
  if p_changes ? 'kind' then
    if jsonb_typeof(p_changes -> 'kind') is distinct from 'string'
       or p_changes ->> 'kind' not in ('kitchen', 'bar', 'other') then
      raise exception 'kind is kitchen, bar or other' using errcode = '22023', detail = 'kind';
    end if;
    nw := nw || jsonb_build_object('kind', p_changes -> 'kind');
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
  if s.is_active and not (nw ->> 'is_active')::boolean then
    perform app.floor_check_station_unused(w.tenant_id, p_id);
  end if;
  update public.prep_station x
  set name = nw ->> 'name', kind = (nw ->> 'kind')::app.station_kind, is_active = (nw ->> 'is_active')::boolean
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.api_audit('prep_station.updated', 'prep_station', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE /v1/stations/{id}: archive. `changed` false when already archived (no audit row). 23001 while active
-- menu items are routed to it.
create function app.archive_prep_station(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  s public.prep_station;
begin
  w := app.menu_writer();
  perform app.floor_lock(w.tenant_id);
  select * into s from public.prep_station x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'station % not found', p_id using errcode = 'P0002';
  end if;
  changed := s.is_active;
  if not changed then
    return;
  end if;
  perform app.floor_check_station_unused(w.tenant_id, p_id);
  update public.prep_station x set is_active = false where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('prep_station.archived', 'prep_station', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), p_request_id);
end
$$;

revoke all on function
  app.floor_name(jsonb, text, int), app.floor_int(jsonb, text, int), app.floor_diff(jsonb, jsonb),
  app.floor_lock(uuid), app.floor_check_scope(uuid, boolean, uuid[], uuid),
  app.floor_target_area(uuid, boolean, uuid[], uuid), app.floor_check_label(uuid, uuid, text, uuid),
  app.floor_check_area_unused(uuid, uuid), app.floor_check_table_closed(uuid, uuid),
  app.floor_check_station_unused(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function
  app.create_dining_area(jsonb, text), app.update_dining_area(uuid, jsonb, int, text),
  app.archive_dining_area(uuid, text),
  app.create_dining_table(jsonb, text), app.update_dining_table(uuid, jsonb, int, text),
  app.archive_dining_table(uuid, text),
  app.create_prep_station(jsonb, text), app.update_prep_station(uuid, jsonb, int, text),
  app.archive_prep_station(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.create_dining_area(jsonb, text), app.update_dining_area(uuid, jsonb, int, text),
  app.archive_dining_area(uuid, text),
  app.create_dining_table(jsonb, text), app.update_dining_table(uuid, jsonb, int, text),
  app.archive_dining_table(uuid, text),
  app.create_prep_station(jsonb, text), app.update_prep_station(uuid, jsonb, int, text),
  app.archive_prep_station(uuid, text)
  to authenticated;
