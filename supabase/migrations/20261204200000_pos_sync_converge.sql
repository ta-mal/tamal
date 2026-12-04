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
