-- TM-737 (leftovers of the TM-717 review, #737), all in `app.update_staff`:
-- 1. Lookups left on a person who has no PIN (`pin_lookup` set, no `pin_salt`) are cleared on ANY change to that
--    person (a rename too), not only when a place is added or the person comes back. They block a colleague's PIN.
-- 2. The audit says `pin_cleared` only when a PIN went (`has_pin` true to false). Clearing only leftover lookups is
--    not a cleared PIN.
-- 3. The lock-and-collision-check block for a person coming back with no PIN is gone: it could never run (a person
--    with lookups has them cleared first, so `app.reactivate_staff` finds none and cannot answer wait or pin_taken).

create or replace function app.update_staff(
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
  has_lookups boolean;
  clear_lookups boolean;
  pin_cleared text;
  wake boolean := false;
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
  -- lookups with no PIN behind them (no salt) are left over
  select exists (select 1 from public.staff_location sl
                 where sl.tenant_id = w.tenant_id and sl.staff_id = p_id and sl.pin_lookup is not null)
    into has_lookups;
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
  wake := not s.is_active and (nw ->> 'is_active')::boolean;
  if had_pin and cardinality(added) > 0 then
    pin_cleared := 'locations_changed';
  elsif had_pin and wake then
    pin_cleared := 'reactivated';
  end if;
  -- a PIN goes with a place added or a return; lookups with no PIN behind them go with any change
  clear_lookups := pin_cleared is not null or (has_lookups and not had_pin);
  if pin_cleared is not null then
    nw := nw || jsonb_build_object('has_pin', false);
  end if;
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;

  outcome := 'changed';
  begin
    -- is_active stays false here: app.reactivate_staff turns it on, after the PIN (if any) is gone
    update public.staff x
    set display_name = nw ->> 'display_name', pos_role = (nw ->> 'role')::app.member_role,
        is_active = x.is_active and (nw ->> 'is_active')::boolean,
        pin_salt = case when pin_cleared is not null then null else x.pin_salt end,
        pin_key_sealed = case when pin_cleared is not null then null else x.pin_key_sealed end,
        pin_iterations = case when pin_cleared is not null then null else x.pin_iterations end,
        pin_digits = case when pin_cleared is not null then null else x.pin_digits end
    where x.tenant_id = w.tenant_id and x.id = p_id;
    delete from public.staff_location sl
    where sl.tenant_id = w.tenant_id and sl.staff_id = p_id and sl.location_id = any (removed);
    insert into public.staff_location (tenant_id, staff_id, location_id)
    select w.tenant_id, p_id, l from unnest(added) l;
    -- a person with no place has no lookups to clear (app.set_pin_lookups wants at least one place)
    if clear_lookups and cardinality(new_locs) > 0 then
      perform app.set_pin_lookups(w.tenant_id, p_id, w.user_id, new_locs, null);
    end if;
    if wake then
      r := app.reactivate_staff(w.tenant_id, p_id, w.user_id);
      if r.outcome <> 'reactivated' then
        -- not reachable: no lookups are left to wait on or collide; kept so a refusal is never swallowed
        outcome := r.outcome;
        retry_after := r.retry_after;
        raise exception 'the PIN is refused' using errcode = 'TM001';
      end if;
    end if;
  exception when sqlstate 'TM001' then
    return;
  end;
  perform app.api_audit('staff.updated', 'staff', p_id, d.was,
    case when pin_cleared is not null then d.now_is || jsonb_build_object('pin_cleared', pin_cleared) else d.now_is end,
    p_request_id);
  select x.version into version from public.staff x where x.tenant_id = w.tenant_id and x.id = p_id;
end
$$;
