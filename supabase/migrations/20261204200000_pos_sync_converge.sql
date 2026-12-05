-- Follow-ups of TM-161 (20261204090000_pos_sync_read.sql): two ways a device that pulls from an
-- old cursor could end with another catalog than a fresh snapshot.
--
-- TM-287. The day changes what a device holds with no write: a menu item's price at a location
-- whose effective_from or effective_to is crossed (its price, or whether it is held at all, see
-- app.pos_sync_members), and a recipe whose effective_from or effective_to is crossed
-- (MenuItem.has_recipe). app.record_sync_day records, at one location, every menu item with such
-- a date between the last day it recorded there and the location's business today. The snapshot
-- and the pull call it, in a transaction of their own, before they read
-- (mermia_api.pos.sync_read), and read only when the day recorded is the day they read with.
-- This resolves the TODO above app.record_catalog_change in 20261204090000.
--
-- Why a step of the read and not a nightly job: no job runs on a schedule yet (costing/nightly.py
-- waits for one, #38), and a job leaves devices on the old price from midnight until it runs. A
-- step of the read makes "a pull from an old cursor ends equal to a fresh snapshot" hold at every
-- read: whatever a device read on day r, a later run that moves the location from r to today
-- records, with numbers above that read's head, every item whose dated state differs between r
-- and today. It costs one indexed row read per pull, and one short write per location per day.

-- The last business day whose dates are recorded at the location (null: none yet; the first run
-- records every item that has a date up to today, as a device may hold it since any day).
alter table public.sync_counter add column dated_through date;

-- How far the location's dates are recorded, null for a pair that is not a location or one that
-- has recorded none.
create function app.sync_dated_through(p_tenant_id uuid, p_location_id uuid) returns date
language sql stable set search_path = ''
as $$
  select c.dated_through from public.sync_counter c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id
$$;

-- Records at the location every menu item whose price there, or whose recipe, starts or stops
-- applying on a day between the day recorded and app.business_today of the location (either way:
-- a day that goes back, after a timezone change, records the dates it crosses back over), and
-- sets dated_through to today. Returns how many items it recorded. A rerun the same day records
-- nothing and takes no lock; otherwise it takes the location's lock (app.lock_sync) until the
-- caller commits. Raises P0002 for a location that is not the tenant's.
--
-- A date d changes an item's state on day d (an effective_from) or on day d + 1 (the day after an
-- effective_to). Such a day b is crossed going from `since` to `today` when it lies in
-- (least, greatest] of the two.
create function app.record_sync_day(p_tenant_id uuid, p_location_id uuid) returns int
language plpgsql set search_path = ''
as $$
declare
  today constant date := app.business_today(p_location_id);
  since date;
  lo date;
  hi date;
  recorded int;
begin
  if app.sync_dated_through(p_tenant_id, p_location_id) is not distinct from today then
    return 0;
  end if;
  if not exists (select 1 from public.location l where l.tenant_id = p_tenant_id and l.id = p_location_id) then
    raise exception 'location % not found in tenant %', p_location_id, p_tenant_id using errcode = 'P0002';
  end if;
  perform app.lock_sync(p_tenant_id, p_location_id);
  -- read again under the lock: another run may have recorded the day meanwhile
  since := app.sync_dated_through(p_tenant_id, p_location_id);
  if since is not distinct from today then
    return 0;
  end if;
  -- (least and greatest skip a null: with nothing recorded yet lo stays null, every date up to today)
  lo := case when since is not null then least(since, today) end;
  hi := greatest(since, today);

  perform app.record_sync_change(p_tenant_id, p_location_id, 'menu_item', x.id)
  from (
    select p.menu_item_id as id from public.menu_item_price p
    where p.tenant_id = p_tenant_id and p.location_id = p_location_id
      and ((p.effective_from > lo or lo is null) and p.effective_from <= hi
           or (p.effective_to + 1 > lo or lo is null) and p.effective_to + 1 <= hi)
    union
    select r.menu_item_id from public.recipe r
    where r.tenant_id = p_tenant_id and r.menu_item_id is not null
      and ((r.effective_from > lo or lo is null) and r.effective_from <= hi
           or (r.effective_to + 1 > lo or lo is null) and r.effective_to + 1 <= hi)
    order by 1
  ) x;
  get diagnostics recorded = row_count;

  update public.sync_counter c set dated_through = today
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id;
  return recorded;
end
$$;

grant execute on function app.sync_dated_through(uuid, uuid), app.record_sync_day(uuid, uuid) to service_role;

-- TODO: app.pos_sync_page and app.pos_sync_members (20261204090000) do not record the day: a direct
-- caller must run app.record_sync_day first, in its own transaction, and read only when
-- app.sync_dated_through = app.business_today (mermia_api.pos.sync_read does). A later migration
-- may make them raise when the day is not recorded.
-- TODO: `today` is taken before the lock wait, so a run that started before midnight can take the
-- lock after a newer run and move dated_through back one day (extra rows, never a miss). Never
-- moving it back would break a timezone change that goes back, so it stays; store the timezone
-- with dated_through if the extra pass ever costs.

-- TM-289. A held thing never points at one that is not held. Archiving a modifier group recorded
-- only the group, so a device kept its id on every item that used it (MenuItem.modifier_group_ids)
-- while a fresh snapshot leaves it out; a station likewise (MenuItem.station_id). Two new scopes
-- of app.record_catalog_change: 'modifier_group' (like 'tenant'; and when the group's membership
-- may have changed, every menu item that uses it, at every location) and 'station' (like
-- 'location'; and when the station's membership may have changed, every menu item that prints
-- there, at the station's location). This resolves the TODOs at the modifier_group trigger and
-- above app.record_catalog_change in 20261204090000; the function is the same otherwise.
create or replace function app.record_catalog_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  entity constant text := tg_argv[0];
  scope constant text := tg_argv[1];
  id_col constant text := tg_argv[2];
  n constant jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  o constant jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  tenant constant uuid := (coalesce(n, o) ->> 'tenant_id')::uuid;
  -- whether what hangs on a category, an area, a group or a station may have joined or left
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
    select distinct case when scope in ('location', 'area', 'station') then (r ->> 'location_id')::uuid end, (r ->> id_col)::uuid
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
    elsif scope = 'modifier_group' then
      perform app.record_sync_change(tenant, null, entity, ent);
      if hangers_move then
        perform app.record_sync_change(tenant, null, 'menu_item', g.menu_item_id)
        from public.menu_item_modifier_group g where g.tenant_id = tenant and g.group_id = ent
        order by g.menu_item_id;
      end if;
    elsif scope = 'station' then
      perform app.record_sync_change(tenant, loc, entity, ent);
      if hangers_move then
        perform app.record_sync_change(tenant, ml.location_id, 'menu_item', ml.menu_item_id)
        from public.menu_item_location ml where ml.tenant_id = tenant and ml.station_id = ent
        order by ml.menu_item_id;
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

drop trigger sync_catalog on public.modifier_group;
create constraint trigger sync_catalog after insert or update or delete on public.modifier_group
  deferrable initially deferred for each row execute function app.record_catalog_change('modifier_group', 'modifier_group', 'id');
drop trigger sync_catalog on public.prep_station;
create constraint trigger sync_catalog after insert or update or delete on public.prep_station
  deferrable initially deferred for each row execute function app.record_catalog_change('station', 'station', 'id');
