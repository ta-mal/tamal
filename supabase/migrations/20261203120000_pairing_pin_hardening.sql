-- TM-272, TM-273, TM-274: pairing and PIN hardening, the three findings of the TM-265 security
-- review. Each part below resolves one `-- TODO:` of 20261202100000_pos_tables.sql (merged
-- migrations are never edited, so the TODO lines stay there; this file is where they are done):
--   part 1  line 1476, above app.pairing_wait          (TM-272)
--   part 2  line 341, above staff_location_pin_key     (TM-273)
--   part 3  lines 380 and 1433, pos_device and verifier_key_salt (TM-274)

-- 1. Wrong pairing codes: the ceiling holds back only who made a mistake (TM-272) -------------------
-- Before: after p_global_max wrong codes from all addresses together, every address waited, also
-- one that never typed a wrong code. Anyone could stop every restaurant from pairing a device by
-- sending wrong codes, and the count of all addresses was read without a lock, so parallel
-- requests could each read p_global_max - 1 and all go.
-- Now:
--   - an address with no wrong code in the window always may try: a flood cannot block a
--     restaurant whose manager types the right code;
--   - an address with p_max wrong codes waits as before, until the oldest is p_window old;
--   - while all addresses together have p_global_max or more, an address with any wrong code
--     waits until either its own wrong codes leave the window or the ceiling clears. During a
--     flood each address gets one wrong code per window instead of p_max, so many addresses
--     sharing the work get a fifth of the tries.
-- Only the addresses the ceiling can hold back read the count of all addresses, and they read it
-- one at a time: a second lock, taken after the address lock (always in that order, so two
-- callers never wait for each other in a circle) and held until the caller commits.
create or replace function app.pairing_wait(
  p_address text, p_max int default 5, p_window interval default '10 minutes', p_global_max int default 200
) returns int
language plpgsql set search_path = ''
as $$
declare
  since constant timestamptz := now() - p_window;
  mine int;
  my_oldest timestamptz;
  my_newest timestamptz;
  everyone int;
  clears_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('tamal/pairing/' || p_address, 0));
  select count(*), min(f.failed_at), max(f.failed_at) into mine, my_oldest, my_newest
  from public.device_pairing_failure f where f.address = p_address and f.failed_at > since;
  if mine >= p_max then
    return greatest(1, ceil(extract(epoch from my_oldest + p_window - now()))::int);
  end if;
  if mine = 0 then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('tamal/pairing-ceiling', 0));
  select count(*) into everyone from public.device_pairing_failure f where f.failed_at > since;
  if everyone < p_global_max then
    return 0;
  end if;
  -- the ceiling clears when this many of the oldest have left the window
  select f.failed_at into clears_at from public.device_pairing_failure f
  where f.failed_at > since order by f.failed_at offset everyone - p_global_max limit 1;
  return greatest(1, ceil(extract(epoch from least(my_newest, clears_at) + p_window - now()))::int);
end
$$;

-- 2. A PIN a colleague uses: answered a few times, and logged (TM-273) -------------------------------
-- A PIN is unique among the active staff of a location (staff_location_pin_key), so setting a PIN
-- that a colleague uses must be refused, and the refusal tells the person setting it that someone
-- at the location uses that PIN. Unlimited, a manager could try PIN after PIN and collect the
-- PINs of the team. So the backend changes a PIN lookup only through this function, which
--   - refuses a PIN that collides ('pin_taken'), changes nothing, and writes the collision to
--     audit_log (who tried, for whom, at which locations; never the colleague or the PIN), so an
--     owner sees who keeps hitting other people's PINs;
--   - after p_max collisions of one manager in p_window in the tenant, answers 'wait' to every
--     PIN that manager sets, colliding or not, until the oldest of them is p_window old
--     (retry_after seconds): while waiting the answer tells nothing about which PINs are used;
--   - counts one call of a manager at a time (a lock until commit), so parallel calls cannot
--     pass the limit;
--   - otherwise sets the lookups ('set').
-- p_location_ids and p_pin_lookups are the same length: the lookup of the new PIN at each
-- location of the person (each one is keyed per location). Call it before writing the person's
-- other PIN columns (staff.pin_*), and write them only when the outcome is 'set'; on 'pin_taken'
-- or 'wait' write nothing else and commit, so that the log row stays.
-- Linking a person to a location with a lookup (an insert) is not counted here: whoever links
-- does not choose the PIN.
create function app.set_pin_lookups(
  p_tenant_id uuid, p_staff_id uuid, p_set_by uuid, p_location_ids uuid[], p_pin_lookups bytea[],
  p_max int default 5, p_window interval default '24 hours',
  out outcome text, out retry_after int
)
language plpgsql security definer set search_path = ''
as $$
declare
  n constant int := coalesce(cardinality(p_location_ids), 0);
  collisions int;
  oldest timestamptz;
  failed_constraint text;
  taken uuid[];
begin
  if p_set_by is null then
    raise exception 'a PIN is set by someone (p_set_by)' using errcode = '22023';
  end if;
  if n = 0 or n <> coalesce(cardinality(p_pin_lookups), 0) then
    raise exception 'one PIN lookup per location, at least one' using errcode = '22023';
  end if;
  if array_position(p_pin_lookups, null) is not null then
    raise exception 'a PIN lookup is never empty' using errcode = '22023';
  end if;
  if (select count(distinct l) from unnest(p_location_ids) l) <> n then
    raise exception 'each location once' using errcode = '22023';
  end if;
  if (select count(*) from public.staff_location sl
      where sl.tenant_id = p_tenant_id and sl.staff_id = p_staff_id and sl.location_id = any (p_location_ids)) <> n then
    raise exception 'staff % is not linked to every location given', p_staff_id using errcode = 'P0002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('tamal/pin-set/' || p_tenant_id || '/' || p_set_by, 0));
  select count(*), min(a.ts) into collisions, oldest
  from public.audit_log a
  where a.tenant_id = p_tenant_id and a.actor_user_id = p_set_by and a.action = 'staff.pin_collision'
    and a.ts > now() - p_window;
  if collisions >= p_max then
    outcome := 'wait';
    retry_after := greatest(1, ceil(extract(epoch from oldest + p_window - now()))::int);
    return;
  end if;

  begin
    update public.staff_location sl set pin_lookup = x.lookup
    from unnest(p_location_ids, p_pin_lookups) x (location_id, lookup)
    where sl.tenant_id = p_tenant_id and sl.staff_id = p_staff_id and sl.location_id = x.location_id;
  exception when unique_violation then
    get stacked diagnostics failed_constraint = constraint_name;
    if failed_constraint is distinct from 'staff_location_pin_key' then
      raise;
    end if;
    select array_agg(x.location_id order by x.location_id) into taken
    from unnest(p_location_ids, p_pin_lookups) x (location_id, lookup)
    where exists (select 1 from public.staff_location o
                  where o.tenant_id = p_tenant_id and o.location_id = x.location_id and o.pin_lookup = x.lookup
                    and o.staff_is_active and o.staff_id <> p_staff_id);
    insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, after)
    values (p_tenant_id, p_set_by, 'user', 'staff.pin_collision', 'staff', p_staff_id,
            jsonb_build_object('location_ids', to_jsonb(taken)));
    outcome := 'pin_taken';
    retry_after := 0;
    return;
  end;
  outcome := 'set';
  retry_after := 0;
end
$$;
grant execute on function app.set_pin_lookups(uuid, uuid, uuid, uuid[], bytea[], int, interval) to service_role;

-- The backend may still link people to locations, archive them (the mirror column) and update
-- the rest of a link, but not write pin_lookup around the function.
revoke update on public.staff_location from service_role;
grant update (id, tenant_id, staff_id, location_id, staff_is_active, created_at, updated_at, version)
  on public.staff_location to service_role;

-- 3. A device id stays with the tenant and the location it was paired to (TM-274) --------------------
-- pos_device.id is the id the device made for itself and the primary key, so it is already
-- unique across tenants. What was open: moving the row (an update, or an upsert that pairs the
-- same id again with a code of another place), and spending a code of another location of the
-- same tenant (the code's key to its device named only the tenant). The verifier key is derived
-- from the device id and verifier_key_salt, so a device moved elsewhere would also have carried a
-- key the new place never issued.
-- Now:
--   - id, tenant_id and location_id of a device never change (tenant_id already by touch_row);
--   - a used code names a device of its own location: the key from the code to its device
--     includes the location;
--   - the backend never deletes a device: un-pairing sets revoked_at, so an id is never freed for
--     another place. A device un-paired and paired again with a new code of its own location
--     stays allowed (contract 5.8), with a new salt.
-- A tablet moved to another location is paired there under a new device id.
create trigger guard_fixed_columns before update on public.pos_device
  for each row execute function app.guard_fixed_columns('id', 'tenant_id', 'location_id');

alter table public.pos_device add constraint pos_device_location_device_key unique (tenant_id, location_id, id);
alter table public.device_pairing_code
  drop constraint device_pairing_code_device_fkey,
  add constraint device_pairing_code_device_fkey foreign key (tenant_id, location_id, device_id)
    references public.pos_device (tenant_id, location_id, id) on delete restrict;
drop index public.device_pairing_code_device_idx;
create index device_pairing_code_device_idx on public.device_pairing_code (tenant_id, location_id, device_id);

revoke delete on public.pos_device from service_role;
