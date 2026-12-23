-- TM-1250 (proposed, recommended default; contract v0.79.0, Location.waiters_collect): "Los
-- meseros pueden cobrar", a per-location setting, off until the location turns it on (ERMO,
-- 2026-12-15, design 08 question 2). When on, a waiter of the location holds `pos.pay` for the
-- app and the push's checks, and only that; her cash counts in the cashier tablet's open shift
-- (ERMO, 2026-12-22). A flag, no unit, so nothing to tag with app.tag (02-data-model 3.4).

alter table public.location
  add column waiters_collect boolean not null default false;

-- A change reaches the devices in their next pull: the trigger of 20261220120000 with the new
-- column added to the list it watches.
drop trigger sync_location_changed on public.location;
create trigger sync_location_changed after update on public.location
  for each row
  when (old.name is distinct from new.name or old.timezone is distinct from new.timezone
        or old.address is distinct from new.address
        or old.business_day_cutoff is distinct from new.business_day_cutoff
        or old.closed_weekdays is distinct from new.closed_weekdays
        or old.receipt is distinct from new.receipt
        or old.quick_notes is distinct from new.quick_notes
        or old.seats_enabled is distinct from new.seats_enabled
        or old.waiters_collect is distinct from new.waiters_collect)
  execute function app.sync_location_changed();

-- The two functions below are 20261220120000_location_pos_options.sql with the new column
-- carried through, nothing else changed.

create or replace function app.insert_location(p_tenant_id uuid, p_values jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  new_id uuid;
begin
  insert into public.location (tenant_id, name, timezone, address, sr_version, sr_edition,
                               business_day_cutoff, closed_weekdays, receipt, quick_notes,
                               seats_enabled, waiters_collect)
  values (p_tenant_id, p_values ->> 'name', p_values ->> 'timezone', p_values ->> 'address',
          p_values ->> 'sr_version', p_values ->> 'sr_edition',
          coalesce((p_values ->> 'business_day_cutoff')::time, '05:00'),
          array(select jsonb_array_elements_text(p_values -> 'closed_weekdays'))::smallint[],
          coalesce(p_values -> 'receipt', '{}'),
          coalesce(p_values -> 'quick_notes', '[]'),
          coalesce((p_values ->> 'seats_enabled')::boolean, false),
          coalesce((p_values ->> 'waiters_collect')::boolean, false))
  returning location.id into new_id;
  return new_id;
end
$$;

create or replace function app.api_update_location(
  p_id uuid, p_changes jsonb, p_version int,
  out outcome text, out old_values jsonb, out new_values jsonb, out new_version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w uuid;
  loc public.location;
begin
  w := app.settings_writer();
  select * into loc from public.location l
  where l.tenant_id = w and l.id = p_id and app.can_see_location(l.id)
  for no key update;
  if not found then
    raise exception 'location % not found', p_id using errcode = 'P0002';
  end if;
  new_version := loc.version;
  if p_version is not null and p_version <> loc.version then
    outcome := 'stale';
    return;
  end if;
  old_values := jsonb_build_object(
    'name', loc.name, 'timezone', loc.timezone, 'address', loc.address,
    'business_day_cutoff', loc.business_day_cutoff, 'closed_weekdays', to_jsonb(loc.closed_weekdays),
    'receipt', jsonb_strip_nulls(loc.receipt),  -- {} and all-null mean the same
    'quick_notes', loc.quick_notes, 'seats_enabled', loc.seats_enabled,
    'waiters_collect', loc.waiters_collect);
  new_values := old_values || coalesce((
    select jsonb_object_agg(e.key, e.value) from jsonb_each(p_changes) e
    where e.key in ('name', 'timezone', 'address', 'business_day_cutoff', 'closed_weekdays', 'receipt',
                    'quick_notes', 'seats_enabled', 'waiters_collect')), '{}');
  new_values := jsonb_set(new_values, '{receipt}', jsonb_strip_nulls(new_values -> 'receipt'));
  if new_values = old_values then
    outcome := 'unchanged';
    return;
  end if;
  update public.location l set
    name = new_values ->> 'name', timezone = new_values ->> 'timezone', address = new_values ->> 'address',
    business_day_cutoff = (new_values ->> 'business_day_cutoff')::time,
    closed_weekdays = array(select jsonb_array_elements_text(new_values -> 'closed_weekdays'))::smallint[],
    receipt = new_values -> 'receipt',
    quick_notes = new_values -> 'quick_notes',
    seats_enabled = (new_values ->> 'seats_enabled')::boolean,
    waiters_collect = (new_values ->> 'waiters_collect')::boolean
  where l.id = p_id
  returning l.version into new_version;
  outcome := 'updated';
end
$$;
