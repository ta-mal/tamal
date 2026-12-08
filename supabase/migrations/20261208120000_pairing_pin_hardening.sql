-- TM-272, TM-273, TM-274: pairing and PIN hardening, the three findings of the TM-265 security
-- review. Each part below resolves one `-- TODO:` of 20261202100000_pos_tables.sql (merged
-- migrations are never edited, so the TODO lines stay there; this file is where they are done):
--   part 1  line 1476, above app.pairing_wait          (TM-272)
--   part 2  line 341, above staff_location_pin_key     (TM-273)
--   part 3  lines 380 and 1433, pos_device and verifier_key_salt (TM-274)
--   part 4  no TRUNCATE or TRIGGER for the backend on the tables parts 2 and 3 protect
-- Main gained since this was first written: the sync_catalog constraint triggers on staff and
-- staff_location (20261204090000) fire when the functions below write, which records a staff
-- change for the devices (pin_lookup itself is never sent); app.guard_fixed_columns
-- (20261205090000) now raises 42501 with constraint 'pos_document_refused', also on the two
-- tables guarded here.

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
-- PINs of the team. Two calls can answer "a colleague uses it": setting a PIN, and re-activating
-- an archived person whose PIN a colleague took meanwhile. The backend does both only through the
-- two functions below, which share one count:
--   - only a member of the tenant whose role may manage staff (staff.manage), scoped to every
--     location concerned, may call them (else 42501);
--   - a collision is checked against the active colleagues at the location, whatever the state of
--     the person whose PIN is set: an archived person cannot be used to test PINs uncounted;
--   - a collision is refused ('pin_taken'), changes nothing, and is written to audit_log (who
--     tried, for whom, at which locations; never the colleague or the PIN), so an owner sees who
--     keeps hitting other people's PINs;
--   - after p_max collisions of one manager in p_window in the tenant, or p_location_max
--     collisions of all managers together at one of the locations concerned, every PIN that
--     manager sets there is answered 'wait' (retry_after seconds), colliding or not: while
--     waiting the answer tells nothing about which PINs are used. The cap per location keeps
--     the team's PINs safe from several managers taking turns;
--   - an owner of the tenant keeps the limit per person but is never held back by the cap per
--     location, so managers hitting PINs cannot lock the owner out of changing PINs; the owner's
--     collisions are still logged and count towards the cap of every location concerned;
--   - the limits can be made stricter, never looser: p_max 1 to 5, p_location_max 1 to 10,
--     p_window 24 hours to 30 days, never null (else 22023, before anything is read or counted);
--   - one call of a manager, and one call per location, at a time (locks until commit, the
--     manager's first, then the locations in uuid order), so parallel calls cannot pass a limit;
--   - a collision is answered as a value, never an exception, so the log row commits with it.
-- TODO: #157 the backend must commit the transaction after 'pin_taken' and 'wait' (and write
-- nothing else in it): a rollback removes the log row, and with it the collision from both counts.
-- The direct ways around the count are closed too (grants and trigger at the end of this part):
-- the backend cannot write pin_lookup, in an update or an insert (a link is inserted without a
-- lookup, and one deleted and inserted again comes back without one), cannot move a link to
-- another person or location (guard_fixed_columns), and cannot re-activate a person who has a
-- PIN lookup (app.staff_push_active).

-- Who may answer "a colleague uses that PIN": a member of the tenant whose role holds
-- staff.manage, scoped to every location given.
create function app.check_pin_setter(p_tenant_id uuid, p_set_by uuid, p_location_ids uuid[]) returns void
language plpgsql stable set search_path = ''
as $$
begin
  if p_set_by is null then
    raise exception 'a PIN is set by someone (p_set_by)' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.membership m
    where m.tenant_id = p_tenant_id and m.user_id = p_set_by
      and 'staff.manage' = any (app.role_permissions(m.role::text))
      and (m.all_locations or coalesce(p_location_ids, '{}') <@ m.location_ids)
  ) then
    raise exception 'user % may not manage the PINs of staff at these locations', p_set_by using errcode = '42501';
  end if;
end
$$;

-- The limits a caller may pass: as strict as the defaults or stricter, never null.
create function app.check_pin_limits(p_max int, p_window interval, p_location_max int) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_max is null or p_max not between 1 and 5
     or p_location_max is null or p_location_max not between 1 and 10
     or p_window is null or p_window not between interval '24 hours' and interval '30 days' then
    raise exception 'PIN limits are p_max 1 to 5, p_window 24 hours to 30 days, p_location_max 1 to 10'
      using errcode = '22023';
  end if;
end
$$;

-- Takes the locks and answers how long the manager waits: 0 when they may try. An owner of the
-- tenant is held back by their own collisions only, never by the cap per location.
create function app.pin_collision_wait(
  p_tenant_id uuid, p_set_by uuid, p_location_ids uuid[], p_max int, p_window interval, p_location_max int
) returns int
language plpgsql set search_path = ''
as $$
declare
  since constant timestamptz := now() - p_window;
  is_owner constant boolean := exists (
    select 1 from public.membership m
    where m.tenant_id = p_tenant_id and m.user_id = p_set_by and m.role = 'owner');
  place uuid;
  mine_clear_at timestamptz;
  places_clear_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('tamal/pin-set/' || p_tenant_id || '/' || p_set_by, 0));
  for place in select distinct x from unnest(p_location_ids) x order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('tamal/pin-place/' || p_tenant_id || '/' || place, 0));
  end loop;
  -- each limit clears when enough of the oldest collisions have left the window
  select h.ts into mine_clear_at from (
    select a.ts, count(*) over () n, row_number() over (order by a.ts) rn
    from public.audit_log a
    where a.tenant_id = p_tenant_id and a.action = 'staff.pin_collision' and a.actor_user_id = p_set_by
      and a.ts > since) h
  where h.n >= p_max and h.rn = h.n - p_max + 1;
  if not is_owner then
    select max(h.ts) into places_clear_at from (
      select a.ts, count(*) over (partition by x.id) n, row_number() over (partition by x.id order by a.ts) rn
      from unnest(p_location_ids) x (id)
      join public.audit_log a
        on a.tenant_id = p_tenant_id and a.action = 'staff.pin_collision' and a.ts > since
       and (a.after -> 'location_ids') ? x.id::text) h
    where h.n >= p_location_max and h.rn = h.n - p_location_max + 1;
  end if;
  if mine_clear_at is null and places_clear_at is null then
    return 0;
  end if;
  return greatest(1, ceil(extract(epoch from greatest(mine_clear_at, places_clear_at) + p_window - now()))::int);
end
$$;

-- The locations among p_location_ids where an active colleague of p_staff_id uses the lookup given
-- (null: none). A null lookup collides with nobody.
create function app.pin_lookups_taken(
  p_tenant_id uuid, p_staff_id uuid, p_location_ids uuid[], p_pin_lookups bytea[]
) returns uuid[]
language sql stable set search_path = ''
as $$
  select array_agg(x.location_id order by x.location_id)
  from unnest(p_location_ids, p_pin_lookups) x (location_id, lookup)
  where x.lookup is not null
    and exists (select 1 from public.staff_location o
                where o.tenant_id = p_tenant_id and o.location_id = x.location_id and o.pin_lookup = x.lookup
                  and o.staff_is_active and o.staff_id <> p_staff_id)
$$;

create function app.log_pin_collision(p_tenant_id uuid, p_set_by uuid, p_staff_id uuid, p_location_ids uuid[])
returns void
language sql set search_path = ''
as $$
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, after)
  values (p_tenant_id, p_set_by, 'user', 'staff.pin_collision', 'staff', p_staff_id,
          jsonb_build_object('location_ids', to_jsonb(p_location_ids)))
$$;
create index audit_log_pin_collision_idx on public.audit_log (tenant_id, ts) where action = 'staff.pin_collision';

-- Sets or removes a person's PIN lookups. p_location_ids and p_pin_lookups are the same length: the
-- lookup of the new PIN at each location of the person (each one is keyed per location); a null
-- or empty lookup removes the PIN there, and a null p_pin_lookups removes it at every location
-- given. Removing collides with nobody, so it is never counted nor held back. Call it before
-- writing the person's other PIN columns (staff.pin_*), and write them only when the outcome is
-- 'set'; on 'pin_taken' or 'wait' write nothing else and commit, so that the log row stays.
-- TODO: #157 the API must pass as p_set_by (and as p_by of app.reactivate_staff) the user of the
-- verified session, never an id taken from the request body: the scope and both limits are
-- checked and counted for that user, so a forged id would borrow someone else's rights and count.
create function app.set_pin_lookups(
  p_tenant_id uuid, p_staff_id uuid, p_set_by uuid, p_location_ids uuid[], p_pin_lookups bytea[],
  p_max int default 5, p_window interval default '24 hours', p_location_max int default 10,
  out outcome text, out retry_after int
)
language plpgsql security definer set search_path = ''
as $$
declare
  n constant int := coalesce(cardinality(p_location_ids), 0);
  lookups bytea[] := coalesce(p_pin_lookups, array_fill(null::bytea, array[n]));
  setting uuid[];
  wait_s int;
  failed_constraint text;
  taken uuid[];
begin
  if p_set_by is null then
    raise exception 'a PIN is set by someone (p_set_by)' using errcode = '22023';
  end if;
  perform app.check_pin_limits(p_max, p_window, p_location_max);
  if n = 0 or n <> coalesce(cardinality(lookups), 0) then
    raise exception 'one PIN lookup per location, at least one' using errcode = '22023';
  end if;
  if (select count(distinct l) from unnest(p_location_ids) l) <> n then
    raise exception 'each location once' using errcode = '22023';
  end if;
  perform app.check_pin_setter(p_tenant_id, p_set_by, p_location_ids);
  if (select count(*) from public.staff_location sl
      where sl.tenant_id = p_tenant_id and sl.staff_id = p_staff_id and sl.location_id = any (p_location_ids)) <> n then
    raise exception 'staff % is not linked to every location given', p_staff_id using errcode = 'P0002';
  end if;
  lookups := array(select nullif(l, ''::bytea) from unnest(lookups) with ordinality u (l, o) order by o);
  setting := array(select x.location_id from unnest(p_location_ids, lookups) x (location_id, lookup)
                   where x.lookup is not null order by x.location_id);

  if cardinality(setting) > 0 then
    wait_s := app.pin_collision_wait(p_tenant_id, p_set_by, setting, p_max, p_window, p_location_max);
    if wait_s > 0 then
      outcome := 'wait';
      retry_after := wait_s;
      return;
    end if;
    taken := app.pin_lookups_taken(p_tenant_id, p_staff_id, p_location_ids, lookups);
    if taken is not null then
      perform app.log_pin_collision(p_tenant_id, p_set_by, p_staff_id, taken);
      outcome := 'pin_taken';
      retry_after := 0;
      return;
    end if;
  end if;

  begin
    update public.staff_location sl set pin_lookup = x.lookup
    from unnest(p_location_ids, lookups) x (location_id, lookup)
    where sl.tenant_id = p_tenant_id and sl.staff_id = p_staff_id and sl.location_id = x.location_id;
  exception when unique_violation then
    -- a colleague took the PIN between the check and the write
    get stacked diagnostics failed_constraint = constraint_name;
    if failed_constraint is distinct from 'staff_location_pin_key' then
      raise;
    end if;
    taken := app.pin_lookups_taken(p_tenant_id, p_staff_id, p_location_ids, lookups);
    perform app.log_pin_collision(p_tenant_id, p_set_by, p_staff_id, coalesce(taken, setting));
    outcome := 'pin_taken';
    retry_after := 0;
    return;
  end;
  outcome := 'set';
  retry_after := 0;
end
$$;
grant execute on function app.set_pin_lookups(uuid, uuid, uuid, uuid[], bytea[], int, interval, int) to service_role;

-- Re-activates an archived person. A person with no PIN lookup comes back at once ('reactivated').
-- One with lookups is counted like a PIN being set: 'wait' while p_by waits, 'pin_taken' (logged,
-- the person stays archived) when a colleague took one of the PINs meanwhile; then set a new PIN
-- or remove it with app.set_pin_lookups and re-activate again. Commit after every answer.
-- p_by must manage staff at every location the person is linked to, PIN or not (a person linked
-- to no location: at every location of the tenant).
create function app.reactivate_staff(
  p_tenant_id uuid, p_staff_id uuid, p_by uuid,
  p_max int default 5, p_window interval default '24 hours', p_location_max int default 10,
  out outcome text, out retry_after int
)
language plpgsql security definer set search_path = ''
as $$
declare
  active boolean;
  linked uuid[];
  places uuid[];
  lookups bytea[];
  wait_s int;
  failed_constraint text;
  taken uuid[];
begin
  perform app.check_pin_limits(p_max, p_window, p_location_max);
  perform app.check_pin_setter(p_tenant_id, p_by, '{}');
  select s.is_active into active from public.staff s where s.tenant_id = p_tenant_id and s.id = p_staff_id;
  if active is null then
    raise exception 'staff % is not a person of tenant %', p_staff_id, p_tenant_id using errcode = 'P0002';
  end if;
  select array_agg(sl.location_id) into linked
  from public.staff_location sl where sl.tenant_id = p_tenant_id and sl.staff_id = p_staff_id;
  if linked is null then
    select coalesce(array_agg(l.id), '{}') into linked from public.location l where l.tenant_id = p_tenant_id;
  end if;
  perform app.check_pin_setter(p_tenant_id, p_by, linked);
  select array_agg(sl.location_id order by sl.location_id), array_agg(sl.pin_lookup order by sl.location_id)
    into places, lookups
  from public.staff_location sl
  where sl.tenant_id = p_tenant_id and sl.staff_id = p_staff_id and sl.pin_lookup is not null;
  outcome := 'reactivated';
  retry_after := 0;
  if active then
    return;
  end if;

  if places is not null then
    wait_s := app.pin_collision_wait(p_tenant_id, p_by, places, p_max, p_window, p_location_max);
    if wait_s > 0 then
      outcome := 'wait';
      retry_after := wait_s;
      return;
    end if;
    taken := app.pin_lookups_taken(p_tenant_id, p_staff_id, places, lookups);
    if taken is not null then
      perform app.log_pin_collision(p_tenant_id, p_by, p_staff_id, taken);
      outcome := 'pin_taken';
      return;
    end if;
  end if;

  begin
    update public.staff s set is_active = true where s.tenant_id = p_tenant_id and s.id = p_staff_id;
  exception when unique_violation then
    get stacked diagnostics failed_constraint = constraint_name;
    if failed_constraint is distinct from 'staff_location_pin_key' then
      raise;
    end if;
    taken := app.pin_lookups_taken(p_tenant_id, p_staff_id, places, lookups);
    perform app.log_pin_collision(p_tenant_id, p_by, p_staff_id, coalesce(taken, places));
    outcome := 'pin_taken';
  end;
end
$$;
grant execute on function app.reactivate_staff(uuid, uuid, uuid, int, interval, int) to service_role;

-- Re-activating a person with a PIN lookup directly would answer "a colleague uses that PIN"
-- (a unique violation) uncounted. Only the tables' owner may (migrations, app.reactivate_staff);
-- any other role is refused whether a PIN collides or not, so the refusal tells nothing.
-- Archiving, and re-activating a person with no PIN lookup, stay direct.
create or replace function app.staff_push_active() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.is_active
     and (select c.relowner from pg_catalog.pg_class c where c.oid = tg_relid)
         is distinct from (select r.oid from pg_catalog.pg_roles r where r.rolname = current_user)
     and exists (select 1 from public.staff_location sl
                 where sl.tenant_id = new.tenant_id and sl.staff_id = new.id and sl.pin_lookup is not null) then
    raise exception 'a person with a PIN is re-activated through app.reactivate_staff' using errcode = '42501';
  end if;
  update public.staff_location sl set staff_is_active = new.is_active
  where sl.tenant_id = new.tenant_id and sl.staff_id = new.id;
  return null;
end
$$;

-- The backend may still link people to locations, unlink them (delete), archive them (the mirror
-- column) and update the rest of a link, but not write pin_lookup around the function: neither
-- in an update nor in an insert, where a 23505 on staff_location_pin_key would tell it, uncounted,
-- that someone there uses that PIN. A link deleted and inserted again comes back without a PIN.
-- TODO: #157 the staff API re-activates a person with a PIN only through app.reactivate_staff, and
-- inserts a link without pin_lookup, then sets the PIN through app.set_pin_lookups.
revoke update, insert on public.staff_location from service_role;
grant update (id, tenant_id, staff_id, location_id, staff_is_active, created_at, updated_at, version),
      insert (id, tenant_id, staff_id, location_id, staff_is_active, created_at, updated_at, version)
  on public.staff_location to service_role;
-- A link and its PIN stay with the person and the location they were written for: moving a link
-- that carries a lookup to a colleague or another location would test that PIN there uncounted.
create trigger guard_fixed_columns before update on public.staff_location
  for each row execute function app.guard_fixed_columns('staff_id', 'location_id');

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
-- TODO: #274 a tablet moved to another location without being wiped pairs again with its old id
-- and gets a raw database error (42501 'pos_document_refused' from guard_fixed_columns on an
-- upsert, 23503 on spending the code). POST /v1/devices/pair must answer it with its own error
-- code that tells the app to make a new device id and pair again.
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

-- 4. No TRUNCATE or TRIGGER for the backend on these tables -------------------------------------------
-- Supabase's default privileges give service_role TRUNCATE and TRIGGER on every public table.
-- TRUNCATE skips the row grants above: on pos_device it frees device ids (part 3), on
-- staff_location it removes every link with its PIN at once, on staff it removes every person,
-- and on the two pairing tables it wipes the wrong-code count or the codes. A trigger the backend
-- made would run as the tables' owner inside the definer functions of part 2 (app.reactivate_staff
-- writes staff). Neither is a flow of the backend.
-- TODO: #311 the same sweep over every other POS table (sync_change and sync_counter included).
revoke truncate, trigger on public.staff, public.staff_location, public.pos_device,
  public.device_pairing_code, public.device_pairing_failure from service_role;
