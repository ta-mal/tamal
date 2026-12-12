-- TM-157: the back office reads, creates, changes and deactivates the POS staff and sets their PINs on the real API
-- (`/v1/staff`, `PUT /v1/staff/{id}/pin`), as areas and stations already are (20261212150000_floor_station_writes.sql).
--
-- Five definers that check the caller with app.staff_writer() (an account session with `staff.manage`, in its claims
-- and its membership, else 42501 = 403): app.read_staff, app.create_staff, app.update_staff, app.archive_staff and
-- app.set_staff_pin. A POS person is a `staff` row with `pos_role` (imported staff, with none, are not the API's).
--
-- Scope. A person works at the locations they are linked to (staff_location). A writer reaches a person only when
-- EVERY location of the person is in the writer's scope (an owner or admin of all locations reaches everyone); a
-- reader sees a person with at least one linked location in scope, and the locations in scope only. Anyone outside
-- is P0002 (404), like another tenant's. The locations a writer links a person to must be in scope too (P0002: out of
-- scope looks like not there).
--
-- Roles. An owner sets any role of the contract but `support` (Tamal's own staff, not a restaurant's: 22023 `role`);
-- an admin the same but never owner. Any other writer (a manager) creates or changes only cashier, waiter and kitchen.
-- Nobody but an owner touches, deactivates or sets the PIN of a person who is an owner today, or makes one: else
-- 42501 (403). A manager likewise touches only a person who is a cashier, waiter or kitchen today.
--
-- PINs. The PIN never reaches the database: the API passes what it derives (salt, the pin key sealed with the server
-- secret, PBKDF2 iterations, digits, and one `pin_lookup` per location). The lookups go through app.set_pin_lookups
-- and app.reactivate_staff (20261208120000_pairing_pin_hardening.sql), which keep the unique index of active people,
-- the collision log (`staff.pin_collision`) and its limits. Those two answer a collision as a value, and the log row
-- must survive: so when a create or an update is refused for a PIN, its other writes are undone in a sub-transaction
-- and the collision is logged again, outside it. The API commits after 'pin_taken' and 'wait'.
-- Adding a location to a person who has a PIN removes the PIN (the lookup of the new location cannot be derived from
-- what is stored): the person has no PIN until it is set again; the audit row says has_pin went false and `pin_cleared: "locations_changed"`.
-- Setting a PIN always writes (new salt, version, audit row), also the same PIN again: a "no change" answer would let
-- a manager test guesses against a person's PIN without the collision count.
--
-- Each change writes one audit row (app.api_audit, with the request id; before/after hold only what changed and
-- never a PIN or anything derived from it); the same values again write none. The sync_catalog triggers of staff and
-- staff_location already move the devices' cursor; a deactivated person leaves the snapshot.
--
-- shortcut: the PIN material comes from the caller (it needs the server secret, which the database does not have), so a
-- manager who calls these definers by hand can pass lookups of their choosing; they can only weaken their own tenant's
-- PIN checks and cannot make a sealed key the server opens. Callers are the API only (app is not exposed to clients).

-- The member who writes staff: an account session whose role holds staff.manage. `member_role` is the membership's.
create function app.staff_writer(
  out tenant_id uuid, out user_id uuid, out member_role text, out all_locations boolean, out location_ids uuid[]
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  c record;
begin
  c := app.api_caller();
  if (auth.jwt() ->> 'session') is distinct from 'account' or not app.has_permission('staff.manage') then
    raise exception 'staff.manage on an account session is needed to manage staff' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, all_locations, location_ids
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'staff.manage' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not manage staff', c.user_id using errcode = '42501';
  end if;
  tenant_id := c.tenant_id;
  user_id := c.user_id;
end
$$;

-- The roles a POS person may have: the contract's, but not support.
create function app.staff_check_role(p_role text) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_role is null or p_role not in ('owner', 'admin', 'manager', 'cashier', 'waiter', 'kitchen') then
    raise exception 'role is owner, admin, manager, cashier, waiter or kitchen' using errcode = '22023', detail = 'role';
  end if;
end
$$;

-- 42501 unless the writer may give or touch this role: an owner any; an admin any but owner; anyone else (a manager)
-- only the POS roles. Called with the person's role today and with the role being given: so only an owner creates,
-- changes, deactivates or sets the PIN of an owner, or makes one.
create function app.staff_role_allowed(p_member_role text, p_role text) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_member_role <> 'owner'
     and (p_role = 'owner' or (p_member_role <> 'admin' and p_role not in ('cashier', 'waiter', 'kitchen'))) then
    raise exception 'a % may not manage a person with role %', p_member_role, p_role using errcode = '42501';
  end if;
end
$$;

-- Whether the writer reaches the person (p_write: every linked location in scope) or sees them (some in scope).
create function app.staff_in_scope(
  p_tenant uuid, p_all boolean, p_locations uuid[], p_staff uuid, p_write boolean
) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_all or case when p_write then
      exists (select 1 from public.staff_location sl where sl.tenant_id = p_tenant and sl.staff_id = p_staff)
      and not exists (select 1 from public.staff_location sl
                      where sl.tenant_id = p_tenant and sl.staff_id = p_staff
                        and not app.menu_in_scope(p_tenant, p_all, p_locations, sl.location_id))
    else
      exists (select 1 from public.staff_location sl
              where sl.tenant_id = p_tenant and sl.staff_id = p_staff
                and app.menu_in_scope(p_tenant, p_all, p_locations, sl.location_id))
    end
$$;

-- The locations a person is linked to: at least one, each once, each of the tenant and in the writer's scope.
-- 22023 `location_ids` for the list; P0002 for a location out of scope or not there (the same answer for each).
create function app.staff_check_locations(p_tenant uuid, p_all boolean, p_locations uuid[], p_ids uuid[])
returns uuid[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  one uuid;
begin
  if p_ids is null or cardinality(p_ids) not between 1 and 100
     or (select count(distinct x) from unnest(p_ids) x) <> cardinality(p_ids) then
    raise exception 'location_ids are 1 to 100 locations, each once' using errcode = '22023', detail = 'location_ids';
  end if;
  foreach one in array p_ids loop
    if not app.menu_in_scope(p_tenant, p_all, p_locations, one) then
      raise exception 'location % not found', one using errcode = 'P0002';
    end if;
  end loop;
  return array(select x from unnest(p_ids) x order by x);
end
$$;

-- The PIN material the API derives is complete: every part given, and one non-empty lookup per location.
-- It does not check what the parts are (the salt's and sealed key's sizes, the iterations and the digits are
-- checked by the constraints of `staff`), nor that a lookup belongs to the PIN: only the API can know.
create function app.staff_check_pin_material(
  p_locations uuid[], p_salt bytea, p_sealed bytea, p_iterations int, p_digits int, p_lookups bytea[]
) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_salt is null or p_sealed is null or p_iterations is null or p_digits is null or p_lookups is null
     or cardinality(p_lookups) is distinct from cardinality(p_locations)
     or exists (select 1 from unnest(p_lookups) l where l is null or octet_length(l) = 0) then
    raise exception 'the PIN is not complete' using errcode = '22023', detail = 'pin';
  end if;
end
$$;

-- The locations of a person, sorted.
create function app.staff_locations(p_tenant uuid, p_staff uuid) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(sl.location_id order by sl.location_id), '{}')
  from public.staff_location sl where sl.tenant_id = p_tenant and sl.staff_id = p_staff
$$;

-- Reads -----------------------------------------------------------------------------------------------------

-- GET /v1/staff and /v1/staff/{id} (`p_id`). Keyset by id after `p_after`; inactive people only when asked or by id.
create function app.read_staff(p_id uuid, p_include_inactive boolean, p_after uuid, p_limit int)
returns table (
  id uuid, display_name text, role text, location_ids uuid[], is_active boolean, has_pin boolean,
  user_id uuid, version int
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.staff_writer();
  return query
    select s.id, s.display_name, s.pos_role::text,
           array(select sl.location_id from public.staff_location sl
                 where sl.tenant_id = s.tenant_id and sl.staff_id = s.id
                   and app.menu_in_scope(s.tenant_id, w.all_locations, w.location_ids, sl.location_id)
                 order by sl.location_id),
           s.is_active, s.pin_salt is not null, s.user_id, s.version
    from public.staff s
    where s.tenant_id = w.tenant_id and s.pos_role is not null
      and (p_id is null or s.id = p_id)
      and (p_id is not null or s.id > p_after)
      and (p_include_inactive or s.is_active)
      and app.staff_in_scope(s.tenant_id, w.all_locations, w.location_ids, s.id, false)
    order by s.id
    limit p_limit;
end
$$;

-- Writes ----------------------------------------------------------------------------------------------------

-- POST /v1/staff. `p_values` is the contract's StaffCreate without the PIN (display_name, role); `p_locations` its
-- location_ids. The PIN material is null for a person with no PIN. `outcome` 'created', or 'pin_taken' / 'wait' with
-- nothing written (the collision is logged, as app.set_pin_lookups does). One audit row `staff.created`.
create function app.create_staff(
  p_values jsonb, p_id uuid, p_locations uuid[],
  p_salt bytea, p_sealed bytea, p_iterations int, p_digits int, p_lookups bytea[],
  p_request_id text default null,
  out outcome text, out retry_after int, out staff_id uuid
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  nm text;
  rl text;
  locs uuid[];
  has_pin constant boolean := p_salt is not null;
  r record;
begin
  w := app.staff_writer();
  if p_id is null then
    raise exception 'an id is needed' using errcode = '22023';
  end if;
  nm := app.floor_name(kept, 'display_name', 120);
  rl := kept ->> 'role';
  perform app.staff_check_role(rl);
  perform app.staff_role_allowed(w.member_role, rl);
  locs := app.staff_check_locations(w.tenant_id, w.all_locations, w.location_ids, p_locations);
  if has_pin then
    perform app.staff_check_pin_material(p_locations, p_salt, p_sealed, p_iterations, p_digits, p_lookups);
    -- the locks of app.set_pin_lookups, taken here too: they outlive the sub-transaction that may be undone
    perform app.pin_collision_wait(w.tenant_id, w.user_id, locs, 5, '24 hours', 10);
  end if;
  outcome := 'created';
  retry_after := 0;
  begin
    insert into public.staff (id, tenant_id, display_name, pos_role, pin_salt, pin_key_sealed, pin_iterations, pin_digits)
    values (p_id, w.tenant_id, nm, rl::app.member_role, p_salt, p_sealed, p_iterations, p_digits::smallint);
    insert into public.staff_location (tenant_id, staff_id, location_id)
    select w.tenant_id, p_id, l from unnest(p_locations) l;
    if has_pin then
      r := app.set_pin_lookups(w.tenant_id, p_id, w.user_id, p_locations, p_lookups);
      if r.outcome <> 'set' then
        outcome := r.outcome;
        retry_after := r.retry_after;
        raise exception 'the PIN is refused' using errcode = 'TM001';
      end if;
    end if;
  exception when sqlstate 'TM001' then
    -- the person and the links are undone, and so is the collision log row: log it again
    if outcome = 'pin_taken' then
      perform app.log_pin_collision(w.tenant_id, w.user_id, p_id,
        coalesce(app.pin_lookups_taken(w.tenant_id, p_id, p_locations, p_lookups), locs));
    end if;
    return;
  end;
  staff_id := p_id;
  perform app.api_audit('staff.created', 'staff', p_id, null,
    jsonb_build_object('display_name', nm, 'role', rl,
                       'location_ids', to_jsonb(array(select l::text from unnest(locs) l order by 1)),
                       'has_pin', has_pin),
    p_request_id);
end
$$;

-- PATCH /v1/staff/{id}. `p_changes` holds display_name, role, location_ids and is_active (all optional).
-- `outcome` 'stale', 'same' (no write, no audit row), 'changed' (one audit row `staff.updated`), or 'pin_taken' /
-- 'wait' (re-activating a person whose PIN a colleague took: nothing is written, the collision is logged).
create function app.update_staff(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out retry_after int, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  s public.staff;
  keys constant text[] := array['display_name', 'role', 'location_ids', 'is_active'];
  key text;
  cur_locs uuid[];
  new_locs uuid[];
  added uuid[];
  removed uuid[];
  had_pin boolean;
  pin_cleared boolean := false;
  wake boolean := false;
  places uuid[];
  lookups bytea[];
  cur jsonb;
  nw jsonb;
  d record;
  r record;
begin
  w := app.staff_writer();
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  select * into s from public.staff x
  where x.tenant_id = w.tenant_id and x.id = p_id and x.pos_role is not null
  for update;
  if not found or not app.staff_in_scope(w.tenant_id, w.all_locations, w.location_ids, p_id, true) then
    raise exception 'staff % not found', p_id using errcode = 'P0002';
  end if;
  perform app.staff_role_allowed(w.member_role, s.pos_role::text);
  version := s.version;
  retry_after := 0;
  if p_version is not null and p_version <> s.version then
    outcome := 'stale';
    return;
  end if;
  cur_locs := app.staff_locations(w.tenant_id, p_id);
  new_locs := cur_locs;
  had_pin := s.pin_salt is not null;
  cur := jsonb_build_object('display_name', s.display_name, 'role', s.pos_role::text,
                            'location_ids', to_jsonb(array(select l::text from unnest(cur_locs) l order by 1)),
                            'is_active', s.is_active, 'has_pin', had_pin);
  nw := cur;
  if p_changes ? 'display_name' then
    nw := nw || jsonb_build_object('display_name', app.floor_name(p_changes, 'display_name', 120));
  end if;
  if p_changes ? 'role' then
    if jsonb_typeof(p_changes -> 'role') is distinct from 'string' then
      raise exception 'role is a text' using errcode = '22023', detail = 'role';
    end if;
    perform app.staff_check_role(p_changes ->> 'role');
    perform app.staff_role_allowed(w.member_role, p_changes ->> 'role');
    nw := nw || jsonb_build_object('role', p_changes ->> 'role');
  end if;
  if p_changes ? 'location_ids' then
    if jsonb_typeof(p_changes -> 'location_ids') is distinct from 'array' then
      raise exception 'location_ids is a list' using errcode = '22023', detail = 'location_ids';
    end if;
    new_locs := app.staff_check_locations(w.tenant_id, w.all_locations, w.location_ids,
                                          array(select jsonb_array_elements_text(p_changes -> 'location_ids'))::uuid[]);
    nw := nw || jsonb_build_object('location_ids', to_jsonb(array(select l::text from unnest(new_locs) l order by 1)));
  end if;
  if p_changes ? 'is_active' then
    if jsonb_typeof(p_changes -> 'is_active') is distinct from 'boolean' then
      raise exception 'is_active is true or false' using errcode = '22023', detail = 'is_active';
    end if;
    nw := nw || jsonb_build_object('is_active', p_changes -> 'is_active');
  end if;
  added := array(select unnest(new_locs) except select unnest(cur_locs));
  removed := array(select unnest(cur_locs) except select unnest(new_locs));
  if cardinality(added) > 0 and had_pin then
    pin_cleared := true;
    nw := nw || jsonb_build_object('has_pin', false);
  end if;
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;

  wake := not s.is_active and (nw ->> 'is_active')::boolean;
  if wake then
    select coalesce(array_agg(sl.location_id order by sl.location_id), '{}'),
           coalesce(array_agg(sl.pin_lookup order by sl.location_id), '{}')
      into places, lookups
    from public.staff_location sl
    where sl.tenant_id = w.tenant_id and sl.staff_id = p_id and sl.pin_lookup is not null;
    if cardinality(places) > 0 then
      -- the locks of app.reactivate_staff, taken here too: they outlive the sub-transaction that may be undone
      perform app.pin_collision_wait(w.tenant_id, w.user_id, places, 5, '24 hours', 10);
    end if;
  end if;

  outcome := 'changed';
  begin
    update public.staff x
    set display_name = nw ->> 'display_name', pos_role = (nw ->> 'role')::app.member_role,
        is_active = x.is_active and (nw ->> 'is_active')::boolean,
        pin_salt = case when pin_cleared then null else x.pin_salt end,
        pin_key_sealed = case when pin_cleared then null else x.pin_key_sealed end,
        pin_iterations = case when pin_cleared then null else x.pin_iterations end,
        pin_digits = case when pin_cleared then null else x.pin_digits end
    where x.tenant_id = w.tenant_id and x.id = p_id;
    delete from public.staff_location sl
    where sl.tenant_id = w.tenant_id and sl.staff_id = p_id and sl.location_id = any (removed);
    insert into public.staff_location (tenant_id, staff_id, location_id)
    select w.tenant_id, p_id, l from unnest(added) l;
    if pin_cleared then
      perform app.set_pin_lookups(w.tenant_id, p_id, w.user_id, new_locs, null);
    end if;
    if wake then
      r := app.reactivate_staff(w.tenant_id, p_id, w.user_id);
      if r.outcome <> 'reactivated' then
        outcome := r.outcome;
        retry_after := r.retry_after;
        raise exception 'the PIN is refused' using errcode = 'TM001';
      end if;
    end if;
  exception when sqlstate 'TM001' then
    if outcome = 'pin_taken' then
      perform app.log_pin_collision(w.tenant_id, w.user_id, p_id,
        coalesce(app.pin_lookups_taken(w.tenant_id, p_id, places, lookups), places));
    end if;
    return;
  end;
  perform app.api_audit('staff.updated', 'staff', p_id, d.was,
    case when pin_cleared then d.now_is || jsonb_build_object('pin_cleared', 'locations_changed') else d.now_is end,
    p_request_id);
  select x.version into version from public.staff x where x.tenant_id = w.tenant_id and x.id = p_id;
end
$$;

-- DELETE /v1/staff/{id}: deactivate. `changed` false when already inactive (no audit row). The person's history stays;
-- the PIN is free for another at their locations (the mirror column staff_is_active leaves the unique index).
create function app.archive_staff(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  s public.staff;
begin
  w := app.staff_writer();
  select * into s from public.staff x
  where x.tenant_id = w.tenant_id and x.id = p_id and x.pos_role is not null
  for update;
  if not found or not app.staff_in_scope(w.tenant_id, w.all_locations, w.location_ids, p_id, true) then
    raise exception 'staff % not found', p_id using errcode = 'P0002';
  end if;
  perform app.staff_role_allowed(w.member_role, s.pos_role::text);
  changed := s.is_active;
  if not changed then
    return;
  end if;
  update public.staff x set is_active = false where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('staff.archived', 'staff', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), p_request_id);
end
$$;

-- PUT /v1/staff/{id}/pin. `p_locations` are the locations the API read for the person: they must still be all of
-- them (else 'stale'). `outcome` 'set', 'stale', 'pin_taken' or 'wait' (nothing is written but the collision log).
-- One audit row `staff.pin_set` (has_pin only).
create function app.set_staff_pin(
  p_id uuid, p_locations uuid[], p_salt bytea, p_sealed bytea, p_iterations int, p_digits int, p_lookups bytea[],
  p_request_id text default null,
  out outcome text, out retry_after int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  s public.staff;
  r record;
begin
  w := app.staff_writer();
  select * into s from public.staff x
  where x.tenant_id = w.tenant_id and x.id = p_id and x.pos_role is not null
  for update;
  if not found or not app.staff_in_scope(w.tenant_id, w.all_locations, w.location_ids, p_id, true) then
    raise exception 'staff % not found', p_id using errcode = 'P0002';
  end if;
  perform app.staff_role_allowed(w.member_role, s.pos_role::text);
  perform app.staff_check_pin_material(p_locations, p_salt, p_sealed, p_iterations, p_digits, p_lookups);
  retry_after := 0;
  if cardinality(app.staff_locations(w.tenant_id, p_id)) = 0 then
    raise exception 'the person works at no location' using errcode = '22023', detail = 'location_ids';
  end if;
  if coalesce((select array_agg(l order by l) from unnest(p_locations) l), '{}') is distinct from
     app.staff_locations(w.tenant_id, p_id) then
    outcome := 'stale';
    return;
  end if;
  -- the collision (and its log row) is answered as a value: nothing was written before it, so nothing is undone
  r := app.set_pin_lookups(w.tenant_id, p_id, w.user_id, p_locations, p_lookups);
  outcome := r.outcome;
  retry_after := r.retry_after;
  if r.outcome <> 'set' then
    return;
  end if;
  update public.staff x
  set pin_salt = p_salt, pin_key_sealed = p_sealed, pin_iterations = p_iterations, pin_digits = p_digits::smallint
  where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('staff.pin_set', 'staff', p_id,
                        jsonb_build_object('has_pin', s.pin_salt is not null), jsonb_build_object('has_pin', true),
                        p_request_id);
end
$$;

-- Counts one request that carries a PIN (a create with a PIN, a PIN set, a re-activation of a person with a PIN),
-- whether or not it collides: at most 20 per actor in any hour (sliding). `retry_after` is 0 when the attempt is
-- allowed (and written: one audit row `staff.pin_attempt`, no PIN, no derivative) or the seconds until the oldest of the
-- 20 leaves the hour (nothing written). The API commits right after it, before it derives anything, so the count
-- survives the rollback of the attempt itself. The limit is fixed here, not an argument: a caller cannot loosen it.
create function app.staff_pin_attempt(p_request_id text default null, out retry_after int)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  n int;
  oldest timestamptz;
begin
  w := app.staff_writer();
  perform pg_advisory_xact_lock(hashtextextended('tamal/pin-attempt/' || w.tenant_id || '/' || w.user_id, 0));
  select count(*), min(a.ts) into n, oldest from public.audit_log a
  where a.tenant_id = w.tenant_id and a.actor_user_id = w.user_id and a.action = 'staff.pin_attempt'
    and a.ts > now() - interval '1 hour';
  if n >= 20 then
    retry_after := greatest(1, ceil(extract(epoch from oldest + interval '1 hour' - now()))::int);
    return;
  end if;
  perform app.api_audit('staff.pin_attempt', 'staff', null, null, null, p_request_id);
  retry_after := 0;
end
$$;

create index audit_log_pin_attempt_idx on public.audit_log (tenant_id, actor_user_id, ts)
  where action = 'staff.pin_attempt';

revoke all on function
  app.staff_writer(), app.staff_check_role(text), app.staff_role_allowed(text, text),
  app.staff_in_scope(uuid, boolean, uuid[], uuid, boolean), app.staff_check_locations(uuid, boolean, uuid[], uuid[]),
  app.staff_check_pin_material(uuid[], bytea, bytea, int, int, bytea[]), app.staff_locations(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function
  app.read_staff(uuid, boolean, uuid, int), app.staff_pin_attempt(text),
  app.create_staff(jsonb, uuid, uuid[], bytea, bytea, int, int, bytea[], text),
  app.update_staff(uuid, jsonb, int, text), app.archive_staff(uuid, text),
  app.set_staff_pin(uuid, uuid[], bytea, bytea, int, int, bytea[], text)
  from public, anon, service_role;
grant execute on function
  app.read_staff(uuid, boolean, uuid, int), app.staff_pin_attempt(text),
  app.create_staff(jsonb, uuid, uuid[], bytea, bytea, int, int, bytea[], text),
  app.update_staff(uuid, jsonb, int, text), app.archive_staff(uuid, text),
  app.set_staff_pin(uuid, uuid[], bytea, bytea, int, int, bytea[], text)
  to authenticated;
