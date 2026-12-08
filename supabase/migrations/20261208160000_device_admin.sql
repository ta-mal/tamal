-- TM-159: un-pairing a device (docs/tamal/03-api-contract.md section 5.8).
--
--   GET    /v1/devices        a select as the account: pos_device's policy already keeps it to
--                             the tenant, the locations of the claims and devices.manage
--   DELETE /v1/devices/{id}   app.revoke_device, as the account (authenticated)
--
-- Un-pairing sets revoked_at and nothing else on the device: the row, its folio prefix and every
-- document it pushed stay (the backend never deletes a device, TM-274). From then on its token
-- answers 401 device_revoked on every /v1/pos route (each one reads revoked_at), and a push that
-- began before is waited for (part 2). A new QR of its location brings it back with a new token
-- and a new verifier key (20261208140000_qr_pairing.sql part 5).

-- 1. Un-pairing ---------------------------------------------------------------------------------
-- The account of the request's claims (app.api_caller), with devices.manage both in its claims
-- (which also refuses a PIN session) and in its membership, as app.create_pairing_code. A refusal
-- is 42501 (403). A device of another tenant, at a location outside the membership's scope, or
-- unknown is P0002 (404, the tenancy rule). The row is locked, so two un-pairings, or an
-- un-pairing and a pairing of the same device, run one after the other. A device already
-- un-paired changes nothing (changed = false; the API writes no second audit row). The PIN session
-- tokens given through the device are removed: a token a PIN session got checks the device, and
-- a device paired again under the same id must not bring them back.
create function app.revoke_device(
  p_device_id uuid, out changed boolean, out revoked_at timestamptz, out location_id uuid, out device_name text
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
    raise exception 'devices.manage is needed to un-pair a device' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, member_all, member_locations
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'devices.manage' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not manage devices', c.user_id using errcode = '42501';
  end if;

  select * into dev from public.pos_device d
  where d.tenant_id = c.tenant_id and d.id = p_device_id
  for update;
  if not found
     or not (member_all or coalesce(dev.location_id = any (member_locations), false))
     or not app.can_see_location(dev.location_id) then
    raise exception 'device % not found', p_device_id using errcode = 'P0002';
  end if;

  location_id := dev.location_id;
  device_name := dev.name;
  if dev.revoked_at is not null then
    changed := false;
    revoked_at := dev.revoked_at;
    return;
  end if;
  update public.pos_device d set revoked_at = now()
  where d.tenant_id = c.tenant_id and d.id = p_device_id
  returning d.revoked_at into revoked_at;
  delete from public.pos_session_token t where t.tenant_id = c.tenant_id and t.device_id = p_device_id;
  changed := true;
end
$$;
revoke all on function app.revoke_device(uuid) from public, anon, service_role;
grant execute on function app.revoke_device(uuid) to authenticated;

-- 2. A push holds its device's row until it commits ---------------------------------------------------
-- As 20261205090000_pos_push_apply.sql part 2, with `for share of dv`: an un-pairing that has not
-- committed makes a push that starts wait, and the push then reads revoked_at as committed and is
-- refused (28000); a push that already began makes the un-pairing wait until the push commits. So
-- nothing a push writes lands after the device was un-paired. Pushes of one device share the lock
-- and do not wait for each other.
create or replace function app.pos_push_begin(p_device_id uuid)
returns table (tenant_id uuid, location_id uuid, timezone text, business_day_cutoff time,
               verifier_key_salt bytea, verifier_key_version smallint)
language plpgsql security definer set search_path = ''
as $$
declare
  d record;
begin
  select dv.tenant_id, dv.location_id, dv.revoked_at, l.timezone, l.business_day_cutoff,
         dv.verifier_key_salt, dv.verifier_key_version
  into d
  from public.pos_device dv
  join public.location l on l.tenant_id = dv.tenant_id and l.id = dv.location_id
  where dv.id = p_device_id
  for share of dv;
  if not found then
    raise exception 'pos push: device % is not paired', p_device_id using errcode = 'P0002';
  end if;
  if d.revoked_at is not null then
    raise exception 'pos push: device % was un-paired', p_device_id using errcode = '28000';
  end if;
  perform app.lock_sync(d.tenant_id, d.location_id);
  return query select d.tenant_id, d.location_id, d.timezone, d.business_day_cutoff,
                      d.verifier_key_salt, d.verifier_key_version;
end
$$;
