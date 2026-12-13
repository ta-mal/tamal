-- TM-624: "Nuevo QR" ends the QR before it. Same as 20261212233000_tenant_settings.sql, plus the
-- update marked. A manager who makes a new code because the first was shown to the wrong person
-- or photographed believes the first is dead; until now it paired a tablet for its 5 minutes.
-- The earlier codes of the same account, location and device name that nobody used yet are
-- expired at once, so they answer 'expired' (410, never counted as a wrong code). A code a
-- device already used, one of another account, location or name, and one that already expired
-- stay as they were. The new code is not cancelled if its token collides (the backend draws
-- another and calls again).
create or replace function app.create_pairing_code(
  p_location_id uuid, p_code_hash text, p_device_name text, out code_id uuid, out code_expires_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
  member_all boolean;
  member_locations uuid[];
begin
  c := app.api_caller();
  if not app.has_permission('devices.manage') then
    raise exception 'devices.manage is needed to create a pairing code' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, member_all, member_locations
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'devices.manage' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not manage devices', c.user_id using errcode = '42501';
  end if;
  if not exists (select 1 from public.location l where l.tenant_id = c.tenant_id and l.id = p_location_id)
     or not (member_all or p_location_id = any (member_locations))
     or not app.can_see_location(p_location_id) then
    raise exception 'location % not found', p_location_id using errcode = 'P0002';
  end if;
  if not app.tenant_settings_saved((select t.settings from public.tenant t where t.id = c.tenant_id)) then
    raise exception 'settings_not_saved' using errcode = 'P0001';
  end if;

  delete from public.device_pairing_code d
  where d.expires_at < now() - interval '1 day' or d.used_at < now() - interval '1 day';
  begin
    insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
    values (c.tenant_id, p_location_id, p_code_hash, now() + interval '5 minutes', c.user_id, p_device_name)
    returning id, expires_at into code_id, code_expires_at;
  exception when unique_violation then
    code_id := null;
    code_expires_at := null;
    return;
  end;
  -- TM-624: the new code is in; the unused ones before it stop working.
  update public.device_pairing_code d set expires_at = now()
  where d.tenant_id = c.tenant_id and d.location_id = p_location_id and d.created_by = c.user_id
    and d.device_name = p_device_name and d.used_at is null and d.expires_at > now()
    and d.id <> code_id;
end
$$;
revoke all on function app.create_pairing_code(uuid, text, text) from public;
grant execute on function app.create_pairing_code(uuid, text, text) to authenticated;
