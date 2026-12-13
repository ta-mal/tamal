-- #463 item 1: the rest of the real menu write route (contract v0.22). Since #462 the real
-- `PATCH /v1/menu/items/{id}` set only the price-check marks (app.set_menu_item_marks); the back office
-- could not change a name, a price or anything else on the real API, nor create or archive an item.
--
-- Three back-office writes, each a definer that checks the caller as app.set_menu_item_marks does: an
-- account session (never a PIN session) with `catalog.write` in its claims and its membership (owner,
-- admin, manager), else 42501 (403). Never the WhatsApp agent's tools: any agent tool for the menu goes
-- through `propose_change`. Each change writes exactly one audit row itself (app.api_audit, with the
-- request id), so no caller can skip it; a write that changes nothing writes none.
--
-- Scope (proposed, the recommended default; as #462's marks): a field of the item itself (name, short
-- name, category, kind, SKU, order, archived, the marks, the modifier groups) of an item every location
-- sells needs a scope over every location; one of its own location's items needs that location. A
-- field of one location (the price, the tax rate, the station, sold out) needs only that location: a
-- manager of Centro sets Centro's price of a dish every location sells. Out of scope, another tenant's or
-- an imported modifier: P0002 (404). A value the catalog refuses (an unknown or archived category, group
-- or station, a station of another location): 22023 (422), with the field in DETAIL.
--
-- A new price or tax rate starts today, the location's calendar date (app.business_today, which has no
-- POS cutoff; TODO: #486 a change between midnight and the cutoff), and never
-- changes past sales: the row in effect today ends yesterday and a new row starts today; a row that
-- already starts today (a second change the same day) is changed in place, and the audit row keeps what
-- it was. Every change bumps the item's version and reaches the devices' next pull (the sync_catalog
-- triggers of menu_item, menu_item_price, menu_item_location and menu_item_modifier_group).

-- Who writes ------------------------------------------------------------------------------------------
-- The caller's tenant and membership scope, after the checks of app.set_menu_item_marks. Only the
-- definers below call it.
create function app.menu_writer(out tenant_id uuid, out all_locations boolean, out location_ids uuid[])
language plpgsql stable security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
begin
  c := app.api_caller();
  if (auth.jwt() ->> 'session') is distinct from 'account' or not app.has_permission('catalog.write') then
    raise exception 'catalog.write on an account session is needed to change the menu' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, all_locations, location_ids
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'catalog.write' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not change the menu', c.user_id using errcode = '42501';
  end if;
  tenant_id := c.tenant_id;
end
$$;

-- Whether a membership's scope covers every location of the tenant.
create function app.menu_covers_all(p_tenant uuid, p_all boolean, p_locations uuid[]) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_all or not exists (
    select 1 from public.location l
    where l.tenant_id = p_tenant and not coalesce(l.id = any (p_locations), false))
$$;

-- Whether a location of the tenant is in the caller's scope (and visible under its claims).
create function app.menu_in_scope(p_tenant uuid, p_all boolean, p_locations uuid[], p_location uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.location l
    where l.tenant_id = p_tenant and l.id = p_location and app.can_see_location(l.id)
      and (p_all or coalesce(l.id = any (p_locations), false)))
$$;

-- What the catalog refuses: 22023 with the field in DETAIL. A null value is checked by the caller.
-- `p_place`: the one location a station is for; `p_item_location`: the item's own location (null for
-- an item every location sells).
create function app.menu_check_refs(p_tenant uuid, p_values jsonb, p_place uuid, p_item_location uuid)
returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  groups uuid[];
begin
  if p_values ? 'name' and jsonb_typeof(p_values -> 'name') is distinct from 'string' then
    raise exception 'a name is needed' using errcode = '22023', detail = 'name';
  end if;
  -- A category of one location only for that location's own item.
  if p_values ? 'category_id' and not exists (
       select 1 from public.menu_category mc
       where mc.tenant_id = p_tenant and mc.id = (p_values ->> 'category_id')::uuid and mc.is_active
         and app.can_see_location(mc.location_id)
         and (mc.location_id is null or mc.location_id is not distinct from p_item_location)) then
    raise exception 'no such category' using errcode = '22023', detail = 'category_id';
  end if;
  if p_values ? 'kind' and coalesce(p_values ->> 'kind', '') not in ('dish', 'drink', 'combo', 'other') then
    raise exception 'no such kind' using errcode = '22023', detail = 'kind';
  end if;
  if p_values ? 'modifier_group_ids' then
    if jsonb_typeof(p_values -> 'modifier_group_ids') is distinct from 'array' then
      raise exception 'a list of groups is needed' using errcode = '22023', detail = 'modifier_group_ids';
    end if;
    groups := array(select g::uuid from jsonb_array_elements_text(p_values -> 'modifier_group_ids') g);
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

-- The item's modifier groups as a device sees them: active ones, in their order.
create function app.menu_item_groups(p_tenant uuid, p_item uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(g.id order by mg.sort_order, g.id), '[]')
  from public.menu_item_modifier_group mg
  join public.modifier_group g on g.tenant_id = mg.tenant_id and g.id = mg.group_id
  where mg.tenant_id = p_tenant and mg.menu_item_id = p_item and g.is_active
$$;

-- Sets the item's active groups to `p_groups`, in that order; archived links stay as they are.
create function app.menu_set_groups(p_tenant uuid, p_item uuid, p_groups jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.menu_item_modifier_group mg
  using public.modifier_group g
  where mg.tenant_id = p_tenant and mg.menu_item_id = p_item
    and g.tenant_id = mg.tenant_id and g.id = mg.group_id and g.is_active
    and not (mg.group_id::text in (select jsonb_array_elements_text(p_groups)));
  insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id, sort_order)
  select p_tenant, p_item, x.id::uuid, (x.n - 1)::int
  from jsonb_array_elements_text(p_groups) with ordinality x(id, n)
  on conflict (tenant_id, menu_item_id, group_id) do update set sort_order = excluded.sort_order
    where public.menu_item_modifier_group.sort_order is distinct from excluded.sort_order;
end
$$;

-- One location's price, tax rate, station and "sold out" from `p_changes` (only the keys present).
-- Returns the values before and after, as {} when none of them changes; it writes only on a change.
create function app.menu_set_place(
  p_tenant uuid, p_item uuid, p_place uuid, p_changes jsonb, out was jsonb, out now_is jsonb
)
language plpgsql security definer set search_path = ''
as $$
declare
  today date := app.business_today(p_place);
  cur record;
  has_price boolean;
  station uuid;
  available boolean;
  new_price bigint;
  new_rate numeric;
  key text;
begin
  select p.id, p.price_gross, p.tax_rate, p.effective_from, p.effective_to into cur
  from public.menu_item_price p
  where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
    and p.effective_from <= today and (p.effective_to is null or p.effective_to >= today)
  order by p.effective_from desc, p.id desc limit 1
  for update;
  has_price := found;
  select ml.station_id, ml.is_available into station, available
  from public.menu_item_location ml
  where ml.tenant_id = p_tenant and ml.location_id = p_place and ml.menu_item_id = p_item;
  available := coalesce(available, true);

  was := jsonb_build_object(
    'price', case when has_price then cur.price_gross end,
    'tax_rate', case when has_price then cur.tax_rate end,
    'station_id', station, 'is_available', available);
  now_is := was;
  foreach key in array array['price', 'tax_rate', 'station_id', 'is_available'] loop
    if p_changes ? key then
      now_is := jsonb_set(now_is, array[key], case when key = 'tax_rate' and p_changes ->> key is not null
                                                   then to_jsonb((p_changes ->> key)::numeric)
                                                   else p_changes -> key end);
    end if;
  end loop;
  -- keep only what changes
  was := (select coalesce(jsonb_object_agg(k, was -> k), '{}') from jsonb_object_keys(was) k
          where (was -> k) is distinct from (now_is -> k));
  now_is := (select coalesce(jsonb_object_agg(k, now_is -> k), '{}') from jsonb_object_keys(now_is) k
             where was ? k);
  if now_is = '{}' then
    return;
  end if;

  if now_is ? 'price' or now_is ? 'tax_rate' then
    new_price := coalesce((p_changes ->> 'price')::bigint, case when has_price then cur.price_gross end);
    if new_price is null then
      raise exception 'menu item % has no price at location % to keep', p_item, p_place
        using errcode = '22023', detail = 'price';
    end if;
    new_rate := case when p_changes ? 'tax_rate' then (p_changes ->> 'tax_rate')::numeric
                     when has_price then cur.tax_rate end;
    if has_price and cur.effective_from = today then
      update public.menu_item_price p set price_gross = new_price, tax_rate = new_rate
      where p.tenant_id = p_tenant and p.id = cur.id;
    else
      if has_price then
        update public.menu_item_price p set effective_to = today - 1
        where p.tenant_id = p_tenant and p.id = cur.id;
      end if;
      insert into public.menu_item_price
        (tenant_id, location_id, menu_item_id, price_gross, tax_rate, effective_from, effective_to)
      values (p_tenant, p_place, p_item, new_price, new_rate, today,
              case when has_price then cur.effective_to end);
    end if;
  end if;
  if now_is ? 'station_id' or now_is ? 'is_available' then
    if now_is ? 'station_id' then
      station := (now_is ->> 'station_id')::uuid;
    end if;
    if now_is ? 'is_available' then
      available := (now_is ->> 'is_available')::boolean;
    end if;
    insert into public.menu_item_location (tenant_id, location_id, menu_item_id, station_id, is_available)
    values (p_tenant, p_place, p_item, station, available)
    on conflict (tenant_id, menu_item_id, location_id)
      do update set station_id = excluded.station_id, is_available = excluded.is_available;
  end if;
end
$$;

-- PATCH /v1/menu/items/{id} for any field but the marks alone (those stay app.set_menu_item_marks's,
-- audit `menu_item.marked`). `p_changes` holds only the fields the request sets, as JSON (a null clears
-- `short_name`, `sku`, `station_id`, or puts `tax_rate` back to the tenant's default). `p_location_id`:
-- the location of the price, tax rate, station and "sold out"; without it, the item's own location, or
-- every location for an item every location sells (which needs a scope over every location). A
-- station needs one location. `p_version`, when given, must be the item's (else `outcome` 'stale').
-- `outcome` 'same' when nothing changes (no audit row), else 'changed', with one audit row
-- `menu_item.updated` holding only what changed: the item's fields, and each location's under "at".
create function app.update_menu_item(
  p_item_id uuid, p_changes jsonb, p_location_id uuid, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  item public.menu_item;
  item_keys constant text[] := array['name', 'short_name', 'category_id', 'kind', 'sku', 'sort_order',
                                     'is_active', 'open_price', 'sold_by_weight', 'modifier_group_ids'];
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
  perform app.menu_check_refs(w.tenant_id, p_changes, places[1], item.location_id);

  cur := jsonb_build_object(
    'name', item.name, 'short_name', item.short_name, 'category_id', item.category_id,
    'kind', item.kind, 'sku', item.sku, 'sort_order', item.sort_order, 'is_active', item.is_active,
    'open_price', item.open_price, 'sold_by_weight', item.sold_by_weight,
    'modifier_group_ids', app.menu_item_groups(w.tenant_id, p_item_id));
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
  if was_at <> '{}' then
    was := was || jsonb_build_object('at', was_at);
    now_is := now_is || jsonb_build_object('at', now_at);
  end if;
  if now_is = '{}' then
    outcome := 'same';
    return;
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
                          else i.sold_by_weight end
  where i.tenant_id = w.tenant_id and i.id = p_item_id
  returning i.version into version;
  perform app.api_audit('menu_item.updated', 'menu_item', p_item_id, was, now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- The JSON types of the fields (the API's contract checks them first; this keeps a direct caller to
-- them too). A null is refused but where it means something: short_name, sku, station_id, tax_rate.
create function app.menu_check_values(p_values jsonb) returns void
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

-- POST /v1/menu/items. `p_location_id` null: an item every location sells, priced the same at every
-- location (needs a scope over every location); else that location's own item, priced there (its
-- scope). `p_item` is the contract's MenuItemCreate but `location_id`. One audit row `menu_item.created`.
create function app.create_menu_item(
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
  perform app.menu_check_refs(w.tenant_id, kept, places[1], p_location_id);

  insert into public.menu_item (tenant_id, location_id, name, short_name, category_id, kind, sku,
                                sort_order, open_price, sold_by_weight)
  values (w.tenant_id, p_location_id, kept ->> 'name', kept ->> 'short_name', (kept ->> 'category_id')::uuid,
          coalesce(kept ->> 'kind', 'dish')::app.menu_item_kind, kept ->> 'sku',
          coalesce((kept ->> 'sort_order')::int, 0), coalesce((kept ->> 'open_price')::boolean, false),
          coalesce((kept ->> 'sold_by_weight')::boolean, false))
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

-- DELETE /v1/menu/items/{id}: archive (hidden from the devices' next pull, kept for reports). The scope
-- of a field of the item itself. `changed` false when it was already archived (no audit row); else one
-- audit row `menu_item.archived`.
create function app.archive_menu_item(p_item_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  item public.menu_item;
begin
  w := app.menu_writer();
  select * into item from public.menu_item i
  where i.tenant_id = w.tenant_id and i.id = p_item_id and i.kind <> 'modifier'
    and app.can_see_location(i.location_id)
    and (i.location_id is null or w.all_locations or coalesce(i.location_id = any (w.location_ids), false))
  for no key update;
  if not found then
    raise exception 'menu item % not found', p_item_id using errcode = 'P0002';
  end if;
  if item.location_id is null and not app.menu_covers_all(w.tenant_id, w.all_locations, w.location_ids) then
    raise exception 'menu item % is sold at locations outside the caller''s scope', p_item_id
      using errcode = '42501';
  end if;
  changed := item.is_active;
  if not changed then
    return;
  end if;
  update public.menu_item i set is_active = false where i.tenant_id = w.tenant_id and i.id = p_item_id;
  perform app.api_audit('menu_item.archived', 'menu_item', p_item_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false),
                        p_request_id);
end
$$;

-- The three writes are an account's (they check the caller themselves); the helpers only theirs.
revoke all on function
  app.menu_writer(), app.menu_covers_all(uuid, boolean, uuid[]),
  app.menu_in_scope(uuid, boolean, uuid[], uuid), app.menu_check_refs(uuid, jsonb, uuid, uuid),
  app.menu_check_values(jsonb), app.menu_item_groups(uuid, uuid), app.menu_set_groups(uuid, uuid, jsonb),
  app.menu_set_place(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function
  app.update_menu_item(uuid, jsonb, uuid, int, text), app.create_menu_item(jsonb, uuid, text),
  app.archive_menu_item(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.update_menu_item(uuid, jsonb, uuid, int, text), app.create_menu_item(jsonb, uuid, text),
  app.archive_menu_item(uuid, text)
  to authenticated;

