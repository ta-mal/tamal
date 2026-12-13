-- TM-513: renaming a device (docs/tamal/03-api-contract.md section 5.8 "Renaming", #325).
--
--   PATCH /v1/devices/{id}   app.rename_device, as the account (authenticated)
--
-- As app.revoke_device (20261208160000_device_admin.sql part 1): the account of the request's
-- claims (app.api_caller), with devices.manage in its claims (which refuses a PIN session) and in
-- its membership; a refusal is 42501 (403). A device of another tenant, at a location outside the
-- membership's scope, or unknown is P0002 (404, the tenancy rule), found without touching the
-- device's row lock: a manager cannot learn whether another location's device is pushing, nor make
-- it wait. A blank or longer than 120 characters name is 22023 (the API refuses it with a 422
-- before the database; this is the same rule for any other caller).
--
-- Only name changes: the id, location, folio prefix, verifier key and token stay, so nothing the
-- device had not sent is flagged identity_unverified. An un-paired device can be renamed too. Last
-- write wins (Device has no version, a name is cosmetic); a rename to the name it has still counts
-- as a rename and is audited by the API.
--
-- A push holds the device's row `for share` until it commits (app.pos_push_begin), so the update
-- waits for a push in flight; the API puts a lock_timeout on it (503, retry). It takes no
-- advisory lock: unlike an un-pairing, it needs nothing a push writes, and a push that starts
-- while it waits only waits for the rename's own short row lock.
create function app.rename_device(
  p_device_id uuid, p_name text,
  out old_name text, out id uuid, out name text, out location_id uuid, out platform text,
  out app_version text, out folio_prefix text, out paired_at timestamptz, out paired_by uuid,
  out last_seen_at timestamptz, out revoked_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
  member_all boolean;
  member_locations uuid[];
  dev public.pos_device;
begin
  c := app.api_caller();
  if not app.has_permission('devices.manage') then
    raise exception 'devices.manage is needed to rename a device' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, member_all, member_locations
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'devices.manage' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not manage devices', c.user_id using errcode = '42501';
  end if;
  if p_name is null or p_name !~ '\S' or char_length(p_name) > 120 then
    raise exception 'a device name is 1 to 120 characters and not blank' using errcode = '22023';
  end if;

  -- in scope, without a lock; then the same under the row lock (a pairing may have moved it since)
  perform 1 from public.pos_device d
  where d.tenant_id = c.tenant_id and d.id = p_device_id
    and (member_all or coalesce(d.location_id = any (member_locations), false))
    and app.can_see_location(d.location_id);
  if not found then
    raise exception 'device % not found', p_device_id using errcode = 'P0002';
  end if;
  select * into dev from public.pos_device d
  where d.tenant_id = c.tenant_id and d.id = p_device_id
    and (member_all or coalesce(d.location_id = any (member_locations), false))
    and app.can_see_location(d.location_id)
  for no key update;
  if not found then
    raise exception 'device % not found', p_device_id using errcode = 'P0002';
  end if;

  update public.pos_device d set name = p_name
  where d.tenant_id = c.tenant_id and d.id = p_device_id;

  old_name := dev.name;
  id := dev.id;
  name := p_name;
  location_id := dev.location_id;
  platform := dev.platform::text;
  app_version := dev.app_version;
  folio_prefix := dev.folio_prefix;
  paired_at := dev.paired_at;
  paired_by := dev.paired_by;
  last_seen_at := dev.last_seen_at;
  revoked_at := dev.revoked_at;
end
$$;
revoke all on function app.rename_device(uuid, text) from public, anon, service_role;
grant execute on function app.rename_device(uuid, text) to authenticated;
