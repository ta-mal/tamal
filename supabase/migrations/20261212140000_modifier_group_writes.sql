-- TM-155: the back office creates, changes and archives modifier groups and their options on the real API
-- (`POST/PATCH/DELETE /v1/menu/modifier-groups`), as menu categories already are
-- (20261212130000_menu_category_writes.sql). Linking a group to items already exists: `modifier_group_ids`
-- of the menu item routes.
--
-- Three definers that check the caller with app.menu_writer() (an account session with `catalog.write`, in
-- its claims and its membership, else 42501 = 403). A group is the tenant's, not a location's, so a writer
-- needs a scope over every location. Each change writes one audit row (app.api_audit, with the request id,
-- the group and its options as before/after); the same values again write none. The sync_catalog triggers
-- of modifier_group, modifier_option and modifier_option_effect already move the devices' cursor.
--
-- Options: an input without `id` creates, with `id` edits (one of this group's, else 22023 `options`); an
-- existing option the list leaves out is archived, never deleted. An option's ingredient_effects are the
-- full list: they go to modifier_option_effect, each ingredient one of the tenant's (22023 `options`).
-- Rules (22023, the field in DETAIL): min_select <= max_select, max_select <= the active options.
-- Archiving a group that active menu items still use: 23001 (409), nothing changes.
--
-- shortcut: an item linked to a group after this archive's check but before it commits (the item write
-- reads the group's flag without a lock) is not refused; archived groups are not shown to the devices.

-- The group and its options as one document (the audit's before/after and the "same values" test).
create function app.modifier_group_state(p_tenant uuid, p_id uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'name', g.name, 'min_select', g.min_select, 'max_select', g.max_select, 'is_active', g.is_active,
    'options', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', o.id, 'name', o.name, 'price_delta', o.price_delta, 'sort_order', o.sort_order,
               'is_active', o.is_active,
               'ingredient_effects', coalesce((
                 select jsonb_agg(jsonb_build_object('ingredient_id', e.ingredient_id, 'qty_delta', e.qty_delta)
                                  order by e.ingredient_id)
                 from public.modifier_option_effect e
                 where e.tenant_id = o.tenant_id and e.option_id = o.id), '[]'))
             order by o.id)
      from public.modifier_option o where o.tenant_id = g.tenant_id and o.group_id = g.id), '[]'))
  from public.modifier_group g where g.tenant_id = p_tenant and g.id = p_id
$$;

-- min_select <= max_select <= the group's active options.
create function app.modifier_check_limits(p_tenant uuid, p_group uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  g public.modifier_group;
  active int;
begin
  select * into g from public.modifier_group x where x.tenant_id = p_tenant and x.id = p_group;
  select count(*) into active from public.modifier_option o
  where o.tenant_id = p_tenant and o.group_id = p_group and o.is_active;
  if g.min_select > g.max_select then
    raise exception 'min_select is more than max_select' using errcode = '22023', detail = 'min_select';
  end if;
  if g.max_select > active then
    raise exception 'max_select is more than the active options (%)', active using errcode = '22023', detail = 'max_select';
  end if;
end
$$;

-- 23001: active menu items still use the group. Items of kind 'modifier' (an import's extras) are not
-- menu items to the API.
create function app.modifier_check_group_unused(p_tenant uuid, p_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.menu_item_modifier_group mg
             join public.menu_item i on i.tenant_id = mg.tenant_id and i.id = mg.menu_item_id
             where mg.tenant_id = p_tenant and mg.group_id = p_id and i.is_active and i.kind <> 'modifier') then
    raise exception 'group % is still used by active menu items', p_id using errcode = '23001';
  end if;
end
$$;

-- One option of a `ModifierOptionInput` into the group: created (no id) or edited, its effects set to the
-- list. Returns the option's id. Every refusal is 22023 `options`.
create function app.modifier_apply_option(p_tenant uuid, p_group uuid, p_opt jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  opt_id uuid;
  eff jsonb := coalesce(p_opt -> 'ingredient_effects', '[]');
  e jsonb;
  ing uuid;
  qty numeric;
  seen uuid[] := '{}';
  o_name text;
  o_price bigint;
  o_sort int;
  o_active boolean;
begin
  if jsonb_typeof(p_opt) is distinct from 'object'
     or jsonb_typeof(p_opt -> 'name') is distinct from 'string'
     or btrim(p_opt ->> 'name') = '' or char_length(p_opt ->> 'name') > 120
     or (p_opt ? 'price_delta' and (jsonb_typeof(p_opt -> 'price_delta') is distinct from 'number'
                                    or (p_opt ->> 'price_delta')::numeric <> trunc((p_opt ->> 'price_delta')::numeric)))
     or (p_opt ? 'sort_order' and (jsonb_typeof(p_opt -> 'sort_order') is distinct from 'number'
                                   or (p_opt ->> 'sort_order')::numeric <> trunc((p_opt ->> 'sort_order')::numeric)))
     or (p_opt ? 'is_active' and jsonb_typeof(p_opt -> 'is_active') is distinct from 'boolean')
     or jsonb_typeof(eff) is distinct from 'array' then
    raise exception 'an option is wrong' using errcode = '22023', detail = 'options';
  end if;
  o_name := p_opt ->> 'name';
  o_price := coalesce((p_opt ->> 'price_delta')::bigint, 0);
  o_sort := coalesce((p_opt ->> 'sort_order')::int, 0);
  o_active := coalesce((p_opt ->> 'is_active')::boolean, true);

  for e in select jsonb_array_elements(eff) loop
    if jsonb_typeof(e) is distinct from 'object' or jsonb_typeof(e -> 'ingredient_id') is distinct from 'string'
       or jsonb_typeof(e -> 'qty_delta') not in ('string', 'number') then
      raise exception 'an ingredient effect is wrong' using errcode = '22023', detail = 'options';
    end if;
    ing := (e ->> 'ingredient_id')::uuid;
    qty := (e ->> 'qty_delta')::numeric;
    if qty = 0 or ing = any (seen)
       or not exists (select 1 from public.ingredient i where i.tenant_id = p_tenant and i.id = ing) then
      raise exception 'no such ingredient, a zero quantity, or an ingredient twice' using errcode = '22023', detail = 'options';
    end if;
    seen := seen || ing;
  end loop;

  if jsonb_typeof(p_opt -> 'id') = 'string' then
    opt_id := (p_opt ->> 'id')::uuid;
    perform 1 from public.modifier_option o
    where o.tenant_id = p_tenant and o.group_id = p_group and o.id = opt_id for no key update;
    if not found then
      raise exception 'no such option in this group' using errcode = '22023', detail = 'options';
    end if;
    update public.modifier_option o set name = o_name, price_delta = o_price, sort_order = o_sort, is_active = o_active
    where o.tenant_id = p_tenant and o.id = opt_id
      and (o.name, o.price_delta, o.sort_order, o.is_active) is distinct from (o_name, o_price, o_sort, o_active);
  else
    insert into public.modifier_option (tenant_id, group_id, name, price_delta, sort_order, is_active)
    values (p_tenant, p_group, o_name, o_price, o_sort, o_active)
    returning id into opt_id;
  end if;

  delete from public.modifier_option_effect x
  where x.tenant_id = p_tenant and x.option_id = opt_id and x.ingredient_id <> all (seen);
  for e in select jsonb_array_elements(eff) loop
    insert into public.modifier_option_effect (tenant_id, option_id, ingredient_id, qty_delta)
    values (p_tenant, opt_id, (e ->> 'ingredient_id')::uuid, (e ->> 'qty_delta')::numeric)
    on conflict (tenant_id, option_id, ingredient_id) do update set qty_delta = excluded.qty_delta
      where public.modifier_option_effect.qty_delta is distinct from excluded.qty_delta;
  end loop;
  return opt_id;
end
$$;

-- The group the caller may change, locked: P0002 when not there. A writer needs a scope over every location
-- (the group is the tenant's).
create function app.modifier_group_for_write(p_tenant uuid, p_all boolean, p_locations uuid[], p_id uuid)
returns public.modifier_group
language plpgsql security definer set search_path = ''
as $$
declare
  g public.modifier_group;
begin
  if not app.menu_covers_all(p_tenant, p_all, p_locations) then
    raise exception 'a modifier group is every location''s: a scope over every location is needed' using errcode = '42501';
  end if;
  select * into g from public.modifier_group x where x.tenant_id = p_tenant and x.id = p_id for no key update;
  if not found then
    raise exception 'modifier group % not found', p_id using errcode = 'P0002';
  end if;
  return g;
end
$$;

-- POST /v1/menu/modifier-groups. `p_values` is the contract's ModifierGroupCreate. One audit row
-- `modifier_group.created`.
create function app.create_modifier_group(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  opt jsonb;
  v_min int;
  v_max int;
begin
  w := app.menu_writer();
  if not app.menu_covers_all(w.tenant_id, w.all_locations, w.location_ids) then
    raise exception 'a modifier group is every location''s: a scope over every location is needed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('modifier_group:' || w.tenant_id::text, 0));
  if jsonb_typeof(p_values -> 'name') is distinct from 'string' or btrim(p_values ->> 'name') = ''
     or char_length(p_values ->> 'name') > 120 then
    raise exception 'a name is needed' using errcode = '22023', detail = 'name';
  end if;
  if (p_values ? 'min_select' and jsonb_typeof(p_values -> 'min_select') is distinct from 'number')
     or (p_values ? 'max_select' and jsonb_typeof(p_values -> 'max_select') is distinct from 'number') then
    raise exception 'min_select and max_select are numbers' using errcode = '22023', detail = 'max_select';
  end if;
  v_min := coalesce((p_values ->> 'min_select')::int, 0);
  v_max := coalesce((p_values ->> 'max_select')::int, 1);
  if v_min < 0 or v_max < 1 or v_min > v_max then
    raise exception 'min_select must be between 0 and max_select' using errcode = '22023', detail = 'min_select';
  end if;
  if jsonb_typeof(p_values -> 'options') is distinct from 'array' or jsonb_array_length(p_values -> 'options') = 0 then
    raise exception 'a group needs options' using errcode = '22023', detail = 'options';
  end if;
  insert into public.modifier_group (tenant_id, name, min_select, max_select)
  values (w.tenant_id, p_values ->> 'name', v_min, v_max)
  returning modifier_group.id into id;
  for opt in select jsonb_array_elements(p_values -> 'options') loop
    if jsonb_typeof(opt -> 'id') = 'string' then
      raise exception 'a new group has no options to edit' using errcode = '22023', detail = 'options';
    end if;
    perform app.modifier_apply_option(w.tenant_id, id, opt);
  end loop;
  perform app.modifier_check_limits(w.tenant_id, id);
  perform app.api_audit('modifier_group.created', 'modifier_group', id, null,
                        app.modifier_group_state(w.tenant_id, id), p_request_id);
end
$$;

-- PATCH /v1/menu/modifier-groups/{id}. `p_changes` holds only the fields the request sets; `options` is the
-- full list. `outcome` 'stale' (p_version is not the group's), 'same' (no write, no audit row) or 'changed'
-- (one audit row `modifier_group.updated`, the group before and after). Setting is_active to false follows
-- the archive rule (23001).
create function app.update_modifier_group(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  g public.modifier_group;
  keys constant text[] := array['name', 'min_select', 'max_select', 'options', 'is_active'];
  key text;
  opt jsonb;
  kept uuid[] := '{}';
  opt_id uuid;
  was jsonb;
  now_is jsonb;
  v_name text;
  v_min int;
  v_max int;
  v_active boolean;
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
  -- serializes the writes of a tenant's groups
  perform pg_advisory_xact_lock(hashtextextended('modifier_group:' || w.tenant_id::text, 0));
  g := app.modifier_group_for_write(w.tenant_id, w.all_locations, w.location_ids, p_id);
  version := g.version;
  if p_version is not null and p_version <> g.version then
    outcome := 'stale';
    return;
  end if;
  if (p_changes ? 'name' and jsonb_typeof(p_changes -> 'name') is distinct from 'string')
     or (p_changes ? 'min_select' and jsonb_typeof(p_changes -> 'min_select') is distinct from 'number')
     or (p_changes ? 'max_select' and jsonb_typeof(p_changes -> 'max_select') is distinct from 'number')
     or (p_changes ? 'is_active' and jsonb_typeof(p_changes -> 'is_active') is distinct from 'boolean')
     or (p_changes ? 'options' and jsonb_typeof(p_changes -> 'options') is distinct from 'array') then
    raise exception 'a field has the wrong type' using errcode = '22023';
  end if;
  v_name := coalesce(p_changes ->> 'name', g.name);
  v_min := coalesce((p_changes ->> 'min_select')::int, g.min_select);
  v_max := coalesce((p_changes ->> 'max_select')::int, g.max_select);
  v_active := coalesce((p_changes ->> 'is_active')::boolean, g.is_active);
  if btrim(v_name) = '' or char_length(v_name) > 120 then
    raise exception 'a name is needed' using errcode = '22023', detail = 'name';
  end if;
  if v_min < 0 or v_max < 1 or v_min > v_max then
    raise exception 'min_select must be between 0 and max_select' using errcode = '22023', detail = 'min_select';
  end if;
  if g.is_active and not v_active then
    -- for update, as the DELETE: an item linked before now makes this wait and the check sees it
    perform 1 from public.modifier_group x where x.tenant_id = w.tenant_id and x.id = p_id for update;
    perform app.modifier_check_group_unused(w.tenant_id, p_id);
  end if;

  was := app.modifier_group_state(w.tenant_id, p_id);
  update public.modifier_group x set name = v_name, min_select = v_min, max_select = v_max, is_active = v_active
  where x.tenant_id = w.tenant_id and x.id = p_id
    and (x.name, x.min_select, x.max_select, x.is_active) is distinct from (v_name, v_min, v_max, v_active);

  if p_changes ? 'options' then
    for opt in select jsonb_array_elements(p_changes -> 'options') loop
      opt_id := app.modifier_apply_option(w.tenant_id, p_id, opt);
      if opt_id = any (kept) then
        raise exception 'an option twice' using errcode = '22023', detail = 'options';
      end if;
      kept := kept || opt_id;
    end loop;
    update public.modifier_option o set is_active = false
    where o.tenant_id = w.tenant_id and o.group_id = p_id and o.is_active and o.id <> all (kept);
  end if;
  if p_changes ?| array['min_select', 'max_select', 'options'] or (v_active and not g.is_active) then
    perform app.modifier_check_limits(w.tenant_id, p_id);
  end if;

  now_is := app.modifier_group_state(w.tenant_id, p_id);
  if now_is = was then
    outcome := 'same';
    return;
  end if;
  -- the group's own version moves with its options too (a scalar change above already moved it)
  update public.modifier_group x set updated_at = now()
  where x.tenant_id = w.tenant_id and x.id = p_id and x.version = g.version;
  select x.version into version from public.modifier_group x where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('modifier_group.updated', 'modifier_group', p_id, was, now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE /v1/menu/modifier-groups/{id}: archive. `changed` false when already archived (no audit row); else
-- one audit row `modifier_group.archived`. 23001 while active menu items still use it.
create function app.archive_modifier_group(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  g public.modifier_group;
begin
  w := app.menu_writer();
  perform pg_advisory_xact_lock(hashtextextended('modifier_group:' || w.tenant_id::text, 0));
  g := app.modifier_group_for_write(w.tenant_id, w.all_locations, w.location_ids, p_id);
  -- for update (not no key update): an item linked to it before now (the foreign key's share lock) makes
  -- this wait, and the check below then sees the link
  perform 1 from public.modifier_group x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  changed := g.is_active;
  if not changed then
    return;
  end if;
  perform app.modifier_check_group_unused(w.tenant_id, p_id);
  update public.modifier_group x set is_active = false where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('modifier_group.archived', 'modifier_group', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false),
                        p_request_id);
end
$$;

revoke all on function
  app.modifier_group_state(uuid, uuid), app.modifier_check_limits(uuid, uuid),
  app.modifier_check_group_unused(uuid, uuid), app.modifier_apply_option(uuid, uuid, jsonb),
  app.modifier_group_for_write(uuid, boolean, uuid[], uuid)
  from public, anon, authenticated, service_role;
revoke all on function
  app.create_modifier_group(jsonb, text), app.update_modifier_group(uuid, jsonb, int, text),
  app.archive_modifier_group(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.create_modifier_group(jsonb, text), app.update_modifier_group(uuid, jsonb, int, text),
  app.archive_modifier_group(uuid, text)
  to authenticated;
