-- TM-161: what the snapshot and the pull read (docs/tamal/03-api-contract.md section 5.5,
-- docs/tamal/02-data-model.md section 3.3 "Sync numbers").
--
-- 1. The database records catalog changes. Until now the API had to call
--    app.record_sync_change in the transaction that writes a menu, floor, station or staff row.
--    Other writers already exist (the SR import writes menu items and categories, an approved
--    price change writes menu_item_price) and would leave devices with an old catalog for good.
--    So every catalog table records its own changes, as the location and the settings already
--    do. The triggers are deferred to the commit: the location's sequence is locked only for
--    the last moment of the transaction, as app.next_sync_seq asks ("call it late").
-- 2. Tombstones. A device holds what app.pos_sync_members answers for its location. The pull
--    sends a changed row that is still a member as an upsert, and one that is not any more
--    (archived, deleted, moved to another location, a person unlinked from the location) as a
--    deleted id. The snapshot and the pull use the same function, so a device that pulls from an
--    old cursor ends with exactly the catalog a fresh snapshot gives.
-- 3. One page of changes: app.pos_sync_page answers, after a cursor and up to the head, each
--    changed thing once, at its last number, oldest first.
-- 4. What the snapshot carries besides the catalog: app.pos_snapshot_documents (open orders, open
--    shifts, and what the open shifts are made of).
-- 5. Old change rows can be dropped: app.prune_sync_changes. A cursor older than what is left
--    must take a snapshot again (`reset_required`); app.sync_floor tells where that starts.

-- The kinds of things sync_change records ---------------------------------------------------------
-- The names are the fields of tamal_contracts.sync.PullChanges, in the singular. Orders, shifts and
-- cash movements carry their own number (change_seq) and are never in sync_change.
create function app.sync_entity_types() returns text[]
language sql immutable set search_path = ''
as $$
  select array['location', 'settings', 'menu_category', 'menu_item', 'modifier_group', 'area', 'table',
               'station', 'staff']
$$;
grant execute on function app.sync_entity_types() to service_role;

alter table public.sync_change
  add constraint sync_change_entity_type_known check (entity_type = any (app.sync_entity_types()));
select app.tag('public.sync_change', 'values=app.sync_entity_types()', array['entity_type']);

-- What a device at a location holds ------------------------------------------------------------------
-- One row per catalog thing a device at p_location_id keeps: the catalog part of the snapshot.
-- p_ids, when given, limits the answer to those ids (the pull asks about the things of one page).
-- A location that is not of the tenant holds nothing.
--
-- A held thing never points at one that is not held (MenuItem.category_id and price are required,
-- catalog.py:49,51), except that archiving a modifier group does not record the items that use it
-- (see the TODO at the modifier_group trigger), so membership follows what a row hangs on:
--   menu_category   active, of every location or of this one, and under no category that is not
--                   held (a category in a loop of parents is not held);
--   menu_item       active, not an imported modifier, in a held category, of every location or of
--                   this one, and with a price at this location in effect today
--                   (app.business_today of the location);
--   modifier_group  active;
--   area, station   of this location and active;
--   table           of this location, active, and in an active area;
--   staff           active, with a POS role, and linked to this location.
-- Each of these rows records, when it changes, every thing whose membership it decides (the
-- triggers below: an archived category records the categories under it and their items, an
-- archived area its tables), so membership changes with a number. Only the day does not: see the
-- TODO at app.record_catalog_change.
create function app.pos_sync_members(p_tenant_id uuid, p_location_id uuid, p_ids uuid[] default null)
returns table (entity_type text, entity_id uuid)
language sql stable set search_path = ''
as $$
  with recursive here as (
    select l.tenant_id, l.id, app.business_today(l.id) as today
    from public.location l where l.tenant_id = p_tenant_id and l.id = p_location_id
  ), held_category (id) as (
    select c.id
    from here h join public.menu_category c on c.tenant_id = h.tenant_id
    where c.parent_id is null and c.is_active and (c.location_id is null or c.location_id = h.id)
    union
    select c.id
    from held_category p join public.menu_category c on c.parent_id = p.id
    join here h on c.tenant_id = h.tenant_id
    where c.is_active and (c.location_id is null or c.location_id = h.id)
  )
  select 'menu_category', c.id
  from held_category c
  where p_ids is null or c.id = any (p_ids)
  union all
  select 'menu_item', i.id
  from here h join public.menu_item i on i.tenant_id = h.tenant_id
  where i.is_active and i.kind <> 'modifier' and i.category_id in (select c.id from held_category c)
    and (i.location_id is null or i.location_id = h.id)
    and exists (select 1 from public.menu_item_price p
                where p.tenant_id = h.tenant_id and p.location_id = h.id and p.menu_item_id = i.id
                  and p.effective_from <= h.today and (p.effective_to is null or p.effective_to >= h.today))
    and (p_ids is null or i.id = any (p_ids))
  union all
  select 'modifier_group', g.id
  from here h join public.modifier_group g on g.tenant_id = h.tenant_id
  where g.is_active and (p_ids is null or g.id = any (p_ids))
  union all
  select 'area', a.id
  from here h join public.dining_area a on a.tenant_id = h.tenant_id and a.location_id = h.id
  where a.is_active and (p_ids is null or a.id = any (p_ids))
  union all
  select 'table', t.id
  from here h join public.dining_table t on t.tenant_id = h.tenant_id and t.location_id = h.id
  join public.dining_area a on a.tenant_id = t.tenant_id and a.id = t.area_id
  where t.is_active and a.is_active and (p_ids is null or t.id = any (p_ids))
  union all
  select 'station', s.id
  from here h join public.prep_station s on s.tenant_id = h.tenant_id and s.location_id = h.id
  where s.is_active and (p_ids is null or s.id = any (p_ids))
  union all
  select 'staff', s.id
  from here h join public.staff s on s.tenant_id = h.tenant_id
  where s.is_active and s.pos_role is not null
    and exists (select 1 from public.staff_location sl
                where sl.tenant_id = h.tenant_id and sl.staff_id = s.id and sl.location_id = h.id)
    and (p_ids is null or s.id = any (p_ids))
$$;

-- The documents of the snapshot, by the field of tamal_contracts.sync.PosSnapshot they go in:
--   open_orders     every open order of the location;
--   open_shifts     every open shift of the location;
--   shift_orders    every order no longer open with a payment for one of those shifts;
--   cash_movements  every cash movement of those shifts.
create function app.pos_snapshot_documents(p_tenant_id uuid, p_location_id uuid)
returns table (part text, entity_id uuid)
language sql stable set search_path = ''
as $$
  with open_shift as (
    select s.id from public.pos_shift s
    where s.tenant_id = p_tenant_id and s.location_id = p_location_id and s.status = 'open'
  )
  select 'open_orders', o.id from public.pos_order o
  where o.tenant_id = p_tenant_id and o.location_id = p_location_id and o.status = 'open'
  union all
  select 'open_shifts', s.id from open_shift s
  union all
  select 'shift_orders', o.id from public.pos_order o
  where o.tenant_id = p_tenant_id and o.location_id = p_location_id and o.status <> 'open'
    and exists (select 1 from public.pos_payment p
                where p.tenant_id = o.tenant_id and p.order_id = o.id and p.shift_id in (select id from open_shift))
  union all
  select 'cash_movements', m.id from public.pos_cash_movement m
  where m.tenant_id = p_tenant_id and m.location_id = p_location_id and m.shift_id in (select id from open_shift)
$$;

-- One page of a pull ---------------------------------------------------------------------------------
-- Everything of the location with a number above p_after and up to p_head, each thing once at its
-- last number, oldest first, at most p_limit rows. present is false for a catalog thing that is no
-- longer a member (a tombstone); orders, shifts, cash movements, the location and the settings are
-- always present. The caller reads p_head with app.sync_head first (or in the same repeatable read
-- transaction), asks one row more than it sends to know whether more follow, and answers the seq
-- of the last row it sends as the next cursor.
create function app.pos_sync_page(
  p_tenant_id uuid, p_location_id uuid, p_after bigint, p_head bigint, p_limit int
) returns table (seq bigint, entity_type text, entity_id uuid, present boolean)
language plpgsql stable set search_path = ''
as $$
begin
  if p_after is null or p_after < 0 or p_head is null or p_limit is null or p_limit not between 1 and 1001 then
    raise exception 'pos_sync_page: after % head % limit % (limit is 1 to 1001)', p_after, p_head, p_limit
      using errcode = '22023';
  end if;
  return query
  with feed as (
    select max(c.seq) as seq, c.entity_type, c.entity_id
    from public.sync_change c
    where c.tenant_id = p_tenant_id and c.location_id = p_location_id and c.seq > p_after and c.seq <= p_head
    group by c.entity_type, c.entity_id
    union all
    select o.change_seq, 'order', o.id from public.pos_order o
    where o.tenant_id = p_tenant_id and o.location_id = p_location_id
      and o.change_seq > p_after and o.change_seq <= p_head
    union all
    select s.change_seq, 'shift', s.id from public.pos_shift s
    where s.tenant_id = p_tenant_id and s.location_id = p_location_id
      and s.change_seq > p_after and s.change_seq <= p_head
    union all
    select m.change_seq, 'cash_movement', m.id from public.pos_cash_movement m
    where m.tenant_id = p_tenant_id and m.location_id = p_location_id
      and m.change_seq > p_after and m.change_seq <= p_head
  ), page as (
    select f.seq, f.entity_type, f.entity_id from feed f order by f.seq limit p_limit
  ), member as (
    select m.entity_type, m.entity_id
    from app.pos_sync_members(p_tenant_id, p_location_id, array(select p.entity_id from page p)) m
  )
  -- TODO: nothing schedules app.prune_sync_changes, and a pull from cursor 0 rescans the whole
  -- history (the feed above); a scheduled prune is needed.
  -- Note: a menu item tied to one location is sent as deleted (id only) to the tenant's other
  -- locations; a harmless id-only leak within a tenant.
  select p.seq, p.entity_type, p.entity_id,
         p.entity_type in ('order', 'shift', 'cash_movement', 'location', 'settings')
         or exists (select 1 from member m where m.entity_type = p.entity_type and m.entity_id = p.entity_id)
  from page p
  order by p.seq;
end
$$;

-- Dropping old change rows ---------------------------------------------------------------------------
-- pruned_through: every sync_change row of the location up to this number may be gone. A pull from
-- a cursor below it cannot be answered: the device takes a snapshot again. It only goes up, and
-- never past the head.
alter table public.sync_counter
  add column pruned_through bigint not null default 0 check (pruned_through >= 0),
  add constraint sync_counter_pruned_within check (pruned_through <= last_seq);
select app.tag('public.sync_counter', 'unit=sequence', array['pruned_through']);

create function app.guard_sync_floor() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.pruned_through < old.pruned_through then
    raise exception 'sync_counter.pruned_through never goes back' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger guard_sync_floor before update on public.sync_counter
  for each row execute function app.guard_sync_floor();

-- The lowest cursor a pull still answers for the location (0 until something is pruned).
create function app.sync_floor(p_tenant_id uuid, p_location_id uuid) returns bigint
language sql stable set search_path = ''
as $$
  select coalesce((select c.pruned_through from public.sync_counter c
                   where c.tenant_id = p_tenant_id and c.location_id = p_location_id), 0)
$$;

-- Deletes the location's change rows up to p_through (at most the head) and raises the floor to it.
-- Returns how many rows went. Takes the location's lock, like a writer, until the caller commits.
create function app.prune_sync_changes(p_tenant_id uuid, p_location_id uuid, p_through bigint) returns bigint
language plpgsql set search_path = ''
as $$
declare
  gone bigint;
begin
  if p_through is null or p_through < 0 then
    raise exception 'prune_sync_changes: % is not a place in the sequence', p_through using errcode = '22023';
  end if;
  update public.sync_counter c set pruned_through = greatest(c.pruned_through, p_through)
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id and p_through <= c.last_seq;
  if not found then
    raise exception 'prune_sync_changes: % is past the head of location % in tenant %',
      p_through, p_location_id, p_tenant_id using errcode = '22023';
  end if;
  delete from public.sync_change c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id and c.seq <= p_through;
  get diagnostics gone = row_count;
  return gone;
end
$$;

grant execute on function app.pos_sync_members(uuid, uuid, uuid[]), app.pos_snapshot_documents(uuid, uuid),
  app.pos_sync_page(uuid, uuid, bigint, bigint, int), app.sync_floor(uuid, uuid),
  app.prune_sync_changes(uuid, uuid, bigint)
  to service_role;

-- The database records catalog changes -----------------------------------------------------------
-- One trigger function for every catalog table, told by its arguments what changed:
--   tg_argv[0]  the entity_type recorded;
--   tg_argv[1]  where: 'tenant' (every location of the tenant), 'location' (the row's location_id,
--               old and new), 'staff' (every location the person is linked to), 'option' (the
--               modifier group of the option the row names), 'category_tree' (like 'tenant'; and
--               when the category's membership may have changed, every category under it and
--               every menu item in those), 'area' (like 'location'; and when the area's
--               membership may have changed, its tables);
--   tg_argv[2]  the column that holds the id of the thing recorded.
-- Both the old and the new row are recorded, so a row that moves (another location, another item)
-- leaves a tombstone where it was. A category's or an area's membership may have changed when it
-- is inserted or deleted, or when is_active, location_id or parent_id changed; a rename alone does
-- not record what hangs on it.
--
-- It runs at the commit (a deferred constraint trigger). Before it records anything it locks the
-- sequence of every location of the tenant, in location id order (a counter row is made for a
-- location that has none): a transaction that records at several locations then never waits for
-- one that waits for it. Locking a row the transaction already holds costs nothing more. It is
-- SECURITY DEFINER because the record must be written whoever writes the catalog; as a trigger
-- function nobody can call it.
--
-- TODO: the day changes what a device holds without a write: a price whose effective_from or
-- effective_to is crossed (the item's price, or whether it is held at all, see
-- app.pos_sync_members), and a recipe whose effective_from or effective_to is crossed
-- (MenuItem.has_recipe). Until a daily job records those items at each location's day change
-- (app.record_sync_change(tenant, location, 'menu_item', item)), a device keeps what it had; the
-- snapshot gives the new one.
-- TODO: an archived station leaves menu_item_location.station_id pointing at it; if the document
-- builder sends such an item's station_id as null, the station must also record its items here.
create function app.record_catalog_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  entity constant text := tg_argv[0];
  scope constant text := tg_argv[1];
  id_col constant text := tg_argv[2];
  n constant jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  o constant jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  tenant constant uuid := (coalesce(n, o) ->> 'tenant_id')::uuid;
  -- whether what hangs on a category or an area may have joined or left (see above)
  hangers_move constant boolean := o is null or n is null
    or (o -> 'is_active', o -> 'location_id', o -> 'parent_id') is distinct from (n -> 'is_active', n -> 'location_id', n -> 'parent_id');
  loc uuid;
  ent uuid;
begin
  -- TODO: one change row per location per catalog row, and a lock on every location's counter of
  -- the tenant; a large import may stall POS syncs at every location. Measure before the pilot.
  insert into public.sync_counter (tenant_id, location_id)
  select tenant, l.id from public.location l where l.tenant_id = tenant
  on conflict (tenant_id, location_id) do nothing;
  perform 1 from public.sync_counter c where c.tenant_id = tenant order by c.location_id for update;

  for loc, ent in
    select distinct case when scope in ('location', 'area') then (r ->> 'location_id')::uuid end, (r ->> id_col)::uuid
    from (select n as r union all select o) v
    where r is not null and r ->> id_col is not null
  loop
    if scope = 'tenant' then
      perform app.record_sync_change(tenant, null, entity, ent);
    elsif scope = 'location' then
      perform app.record_sync_change(tenant, loc, entity, ent);
    elsif scope = 'category_tree' then
      perform app.record_sync_change(tenant, null, entity, ent);
      if hangers_move then
        -- the categories under it (a loop of parents ends: union keeps each once) and their items
        perform app.record_sync_change(tenant, null, x.entity_type, x.id)
        from (
          with recursive below (id) as (
            select c.id from public.menu_category c where c.tenant_id = tenant and c.parent_id = ent
            union
            select c.id from below b join public.menu_category c on c.tenant_id = tenant and c.parent_id = b.id
          )
          select 'menu_category' as entity_type, b.id from below b where b.id <> ent
          union all
          select 'menu_item', i.id from public.menu_item i
          where i.tenant_id = tenant and (i.category_id = ent or i.category_id in (select b.id from below b))
        ) x;
      end if;
    elsif scope = 'area' then
      perform app.record_sync_change(tenant, loc, entity, ent);
      if hangers_move then
        perform app.record_sync_change(tenant, t.location_id, 'table', t.id)
        from public.dining_table t where t.tenant_id = tenant and t.area_id = ent;
      end if;
    elsif scope = 'staff' then
      perform app.record_sync_change(tenant, sl.location_id, entity, ent)
      from public.staff_location sl where sl.tenant_id = tenant and sl.staff_id = ent;
    elsif scope = 'option' then
      perform app.record_sync_change(tenant, null, entity, mo.group_id)
      from public.modifier_option mo where mo.tenant_id = tenant and mo.id = ent;
    else
      raise exception 'record_catalog_change: unknown scope %', scope using errcode = '22023';
    end if;
  end loop;
  return null;
end
$$;

create constraint trigger sync_catalog after insert or update or delete on public.menu_category
  deferrable initially deferred for each row execute function app.record_catalog_change('menu_category', 'category_tree', 'id');
create constraint trigger sync_catalog after insert or update or delete on public.menu_item
  deferrable initially deferred for each row execute function app.record_catalog_change('menu_item', 'tenant', 'id');
create constraint trigger sync_catalog after insert or update or delete on public.menu_item_price
  deferrable initially deferred for each row execute function app.record_catalog_change('menu_item', 'location', 'menu_item_id');
create constraint trigger sync_catalog after insert or update or delete on public.menu_item_location
  deferrable initially deferred for each row execute function app.record_catalog_change('menu_item', 'location', 'menu_item_id');
create constraint trigger sync_catalog after insert or update or delete on public.menu_item_modifier_group
  deferrable initially deferred for each row execute function app.record_catalog_change('menu_item', 'tenant', 'menu_item_id');
-- MenuItem.has_recipe; a recipe for a prepared ingredient has no menu_item_id and records nothing.
create constraint trigger sync_catalog after insert or update or delete on public.recipe
  deferrable initially deferred for each row execute function app.record_catalog_change('menu_item', 'tenant', 'menu_item_id');
-- TODO: archiving a modifier group records only the group, not the menu items that use it through
-- menu_item_modifier_group; record those items here when is_active changes.
create constraint trigger sync_catalog after insert or update or delete on public.modifier_group
  deferrable initially deferred for each row execute function app.record_catalog_change('modifier_group', 'tenant', 'id');
create constraint trigger sync_catalog after insert or update or delete on public.modifier_option
  deferrable initially deferred for each row execute function app.record_catalog_change('modifier_group', 'tenant', 'group_id');
create constraint trigger sync_catalog after insert or update or delete on public.modifier_option_effect
  deferrable initially deferred for each row execute function app.record_catalog_change('modifier_group', 'option', 'option_id');
create constraint trigger sync_catalog after insert or update or delete on public.dining_area
  deferrable initially deferred for each row execute function app.record_catalog_change('area', 'area', 'id');
create constraint trigger sync_catalog after insert or update or delete on public.dining_table
  deferrable initially deferred for each row execute function app.record_catalog_change('table', 'location', 'id');
create constraint trigger sync_catalog after insert or update or delete on public.prep_station
  deferrable initially deferred for each row execute function app.record_catalog_change('station', 'location', 'id');
create constraint trigger sync_catalog after insert or update or delete on public.staff
  deferrable initially deferred for each row execute function app.record_catalog_change('staff', 'staff', 'id');
create constraint trigger sync_catalog after insert or update or delete on public.staff_location
  deferrable initially deferred for each row execute function app.record_catalog_change('staff', 'location', 'staff_id');
