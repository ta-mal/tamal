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
-- and a new verifier key (20261208140000_qr_pairing.sql part 5). The PIN sessions it pushed before
-- stand behind nothing it pushes after that: their proofs were made with the old verifier key,
-- and the push checks each proof again with the keys of now (tamal_pos_core.identity).
--
-- The device's lock: the transaction advisory lock hashtextextended('tamal/pair-device/' || id, 0),
-- which app.pair_device already takes, exclusive. A push takes it shared, an un-pairing exclusive.
-- Unlike the row's own share lock, a heavyweight lock queues a new shared request behind an
-- exclusive one that waits: once an un-pairing waits for the pushes in flight, pushes that start
-- later wait behind it, so a tablet pushing over and over cannot keep it waiting. The API puts a
-- time limit on the un-pairing's wait (503, retry).
--
-- TODO: #291 pos_sales_window takes a location's first POS day from min(pos_device.paired_at), and
-- a re-pair sets paired_at to now(): use min(pos_device.created_at), which never moves.

-- 1. Un-pairing ---------------------------------------------------------------------------------
-- The account of the request's claims (app.api_caller), with devices.manage both in its claims
-- (which also refuses a PIN session) and in its membership, as app.create_pairing_code. A refusal
-- is 42501 (403). A device of another tenant, at a location outside the membership's scope, or
-- unknown is P0002 (404, the tenancy rule), found without touching the device's lock: a manager
-- cannot learn whether another location's device is pushing, nor make it wait. A device in scope
-- is then locked (the device's lock, then its row), so two un-pairings, or an un-pairing and a
-- pairing of the same device, run one after the other. A device already un-paired changes nothing
-- (changed = false; the API writes no second audit row). The PIN session tokens given through the
-- device are removed: a token a PIN session got checks the device, and a device paired again
-- under the same id must not bring them back.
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

  -- in scope, without a lock; then the same under the lock (a pairing may have moved it since)
  perform 1 from public.pos_device d
  where d.tenant_id = c.tenant_id and d.id = p_device_id
    and (member_all or coalesce(d.location_id = any (member_locations), false))
    and app.can_see_location(d.location_id);
  if not found then
    raise exception 'device % not found', p_device_id using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tamal/pair-device/' || p_device_id, 0));
  select * into dev from public.pos_device d
  where d.tenant_id = c.tenant_id and d.id = p_device_id
    and (member_all or coalesce(d.location_id = any (member_locations), false))
    and app.can_see_location(d.location_id)
  for no key update;
  if not found then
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

-- 2. A push holds its device until it commits ---------------------------------------------------
-- As 20261205090000_pos_push_apply.sql part 2, with two changes:
--   * the device's lock, shared, before anything else, and the row `for share`: an un-pairing that
--     has not committed (or that waits for pushes in flight) makes a push that starts wait, and
--     the push then reads revoked_at as committed and is refused (28000); a push that already
--     began makes the un-pairing wait until the push commits. So nothing a push writes lands
--     after the device was un-paired. Pushes of one device share the lock;
--   * the token: the backend found the device by its token in a transaction of its own, so an
--     un-pairing and a new pairing of the same id may have committed since. A token the device no
--     longer has pushes nothing (P0002, the route's 401 unauthenticated).
drop function app.pos_push_begin(uuid);
create function app.pos_push_begin(p_device_id uuid, p_token_hash text)
returns table (tenant_id uuid, location_id uuid, timezone text, business_day_cutoff time,
               verifier_key_salt bytea, verifier_key_version smallint)
language plpgsql security definer set search_path = ''
as $$
declare
  d record;
begin
  perform pg_advisory_xact_lock_shared(hashtextextended('tamal/pair-device/' || p_device_id, 0));
  select dv.tenant_id, dv.location_id, dv.revoked_at, l.timezone, l.business_day_cutoff,
         dv.verifier_key_salt, dv.verifier_key_version
  into d
  from public.pos_device dv
  join public.location l on l.tenant_id = dv.tenant_id and l.id = dv.location_id
  where dv.id = p_device_id and dv.token_hash = p_token_hash
  for share of dv;
  if not found then
    raise exception 'pos push: device % is not paired with this token', p_device_id using errcode = 'P0002';
  end if;
  if d.revoked_at is not null then
    raise exception 'pos push: device % was un-paired', p_device_id using errcode = '28000';
  end if;
  perform app.lock_sync(d.tenant_id, d.location_id);
  return query select d.tenant_id, d.location_id, d.timezone, d.business_day_cutoff,
                      d.verifier_key_salt, d.verifier_key_version;
end
$$;
revoke all on function app.pos_push_begin(uuid, text) from public, anon, authenticated;
grant execute on function app.pos_push_begin(uuid, text) to service_role;
