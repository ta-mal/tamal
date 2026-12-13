-- TM-141: the QR pairing endpoints (docs/tamal/03-api-contract.md section 5.8, contract v0.5).
--
--   POST /v1/devices/pairing-codes         app.create_pairing_code, as the account (authenticated)
--   POST /v1/devices/pairing-codes/lookup  app.pairing_code_lookup, as the backend (service_role)
--   POST /v1/devices/pair                  app.pair_device, as the backend (service_role)
--
-- A pairing token is `tamal_pair_` + 32 random bytes; the database keeps only its SHA-256
-- (device_pairing_code.code_hash, as pos_device.token_hash): 256 bits cannot be found by trying
-- values, so no key is needed (02-data-model.md section 3.6). The tenant and the location of a
-- pairing come from the code's row, never from the tablet. Wrong codes are counted per address
-- with #272's app.pairing_wait unchanged; only unknown codes count (an expired or used one was a
-- real token). The address is a keyed hash the backend makes; the token never reaches a log.
-- Closes the open item of 20261208120000_pairing_pin_hardening.sql part 3 (line 408): a tablet
-- moved without being wiped gets 'device_id_taken' instead of a raw database error.

-- 1. The device's name, chosen on the manager's phone -------------------------------------------
-- No code exists before this migration (no route made one), so the column needs no default.
alter table public.device_pairing_code
  add column device_name text not null check (char_length(device_name) <= 120);
select app.add_text_checks('public.device_pairing_code');

-- 2. Creating a pairing QR ------------------------------------------------------------------------
-- The account of the request's claims (app.api_caller), with devices.manage both in its claims
-- (which also refuses a PIN session) and in its membership, for a location of its tenant in its
-- membership's scope. A refusal is 42501 (403); a location it cannot see is P0002 (404, the
-- tenancy rule). Codes of any tenant that expired or were used more than a day ago are removed
-- first; newer ones stay, so an old QR still answers 'expired' or 'used' and is never counted as
-- a wrong code (a 256-bit token never collides, so nothing needs them gone sooner). A token
-- already stored answers null, and the backend draws another.
create function app.create_pairing_code(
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

  delete from public.device_pairing_code d
  where d.expires_at < now() - interval '1 day' or d.used_at < now() - interval '1 day';
  begin
    insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
    values (c.tenant_id, p_location_id, p_code_hash, now() + interval '5 minutes', c.user_id, p_device_name)
    returning id, expires_at into code_id, code_expires_at;
  exception when unique_violation then
    code_id := null;
    code_expires_at := null;
  end;
end
$$;
revoke all on function app.create_pairing_code(uuid, text, text) from public;
grant execute on function app.create_pairing_code(uuid, text, text) to authenticated;

-- 3. What a code is to a caller ---------------------------------------------------------------------
-- After the address's wait: 'wait' (retry_after seconds), 'invalid' (no such code: counted with
-- app.pairing_failed), 'expired', 'used' (another device spent it; for a look, any device), or 'ok'.
-- p_for_pair locks the code's row until commit, so two devices racing one code are answered one
-- after the other. Runs only inside the two functions below.
create function app.pairing_code_check(
  p_code_hash text, p_address text, p_device_id uuid, p_for_pair boolean,
  out outcome text, out retry_after int, out code_id uuid
)
language plpgsql set search_path = ''
as $$
declare
  r public.device_pairing_code;
begin
  retry_after := app.pairing_wait(p_address);
  if retry_after > 0 then
    outcome := 'wait';
    return;
  end if;
  if p_for_pair then
    select * into r from public.device_pairing_code d where d.code_hash = p_code_hash for update;
  else
    select * into r from public.device_pairing_code d where d.code_hash = p_code_hash;
  end if;
  if not found then
    perform app.pairing_failed(p_address);
    outcome := 'invalid';
    return;
  end if;
  code_id := r.id;
  if r.expires_at <= now() then
    outcome := 'expired';
  elsif r.device_id is not null and r.device_id is distinct from p_device_id then
    outcome := 'used';
  else
    outcome := 'ok';
  end if;
end
$$;
revoke all on function app.pairing_code_check(text, text, uuid, boolean) from public;

-- 4. Looking a code up: what it is for, spending nothing ----------------------------------------------
create function app.pairing_code_lookup(
  p_code_hash text, p_address text,
  out outcome text, out retry_after int, out tenant_id uuid, out tenant_name text,
  out location_id uuid, out location_name text, out expires_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
declare
  chk record;
begin
  chk := app.pairing_code_check(p_code_hash, p_address, null, false);
  outcome := chk.outcome;
  retry_after := chk.retry_after;
  if outcome <> 'ok' then
    return;
  end if;
  select t.id, t.name, l.id, l.name, d.expires_at
    into tenant_id, tenant_name, location_id, location_name, expires_at
  from public.device_pairing_code d
  join public.tenant t on t.id = d.tenant_id
  join public.location l on l.tenant_id = d.tenant_id and l.id = d.location_id
  where d.id = chk.code_id;
end
$$;
revoke all on function app.pairing_code_lookup(text, text) from public;
grant execute on function app.pairing_code_lookup(text, text) to service_role;

-- 5. Pairing -----------------------------------------------------------------------------------------
-- After app.pairing_code_check says 'ok', in this order, under a lock on the device id:
--   - a device id paired at another location or tenant: 'device_id_taken'. Nothing is spent and
--     nothing counted: the app makes a new id and pairs with the same code (#274);
--   - the device that spent this code, again (its answer was lost): a new token, the same salt,
--     so the same verifier key. Not once it was un-paired: then the code counts as used, and only
--     a new code brings the device back;
--   - a device of this location that is still paired, with a new code: 'device_id_taken' too.
--     Device ids are not secret (every order names one), so a photographed QR must not take over
--     a working register; a QR adds a device, and only an un-paired one comes back;
--   - an un-paired device of this location with a new code: a new token, a new salt, the code's
--     name, active again; its folio prefix stays its own;
--   - a new device: the next folio prefix of the location (A-Z, then 0-9, then two characters),
--     never one a device of the location ever had, under a lock per location.
-- Then the code is spent, the address's wrong codes are forgotten, and the audit row is written
-- (actor: who made the QR). p_key_version is the server secret's version the backend derives the
-- new verifier key with; the answer carries the salt and version the key is derived from.
create function app.pair_device(
  p_code_hash text, p_address text, p_device_id uuid, p_platform app.device_platform, p_app_version text,
  p_token_hash text, p_key_version smallint, p_request_id text,
  out outcome text, out retry_after int, out device_name text, out folio_prefix text,
  out paired_at timestamptz, out paired_by uuid, out tenant_id uuid, out tenant_name text,
  out location_id uuid, out location_name text, out verifier_key_salt bytea, out verifier_key_version smallint
)
language plpgsql security definer set search_path = ''
as $$
declare
  chk record;
  code public.device_pairing_code;
  dev public.pos_device;
  how text;
  prefix text;
begin
  chk := app.pairing_code_check(p_code_hash, p_address, p_device_id, true);
  outcome := chk.outcome;
  retry_after := chk.retry_after;
  if outcome <> 'ok' then
    return;
  end if;
  select * into code from public.device_pairing_code d where d.id = chk.code_id;

  perform pg_advisory_xact_lock(hashtextextended('tamal/pair-device/' || p_device_id, 0));
  select * into dev from public.pos_device d where d.id = p_device_id;
  if found and ((dev.tenant_id, dev.location_id) is distinct from (code.tenant_id, code.location_id)
                or (code.device_id is null and dev.revoked_at is null)) then
    outcome := 'device_id_taken';
    return;
  end if;

  if code.device_id is not null then
    if dev.revoked_at is not null then
      outcome := 'used';
      return;
    end if;
    -- TODO: #321 make the repeat prove it is the first device (or shorten its window).
    how := 'again';
    update public.pos_device d set token_hash = p_token_hash, platform = p_platform, app_version = p_app_version
    where d.id = p_device_id;
  elsif dev.id is not null then
    how := 're-paired';
    update public.pos_device d
    set token_hash = p_token_hash, name = code.device_name, platform = p_platform, app_version = p_app_version,
        revoked_at = null, verifier_key_salt = default, verifier_key_version = p_key_version,
        paired_at = now(), paired_by = code.created_by
    where d.id = p_device_id;
  else
    how := 'new';
    perform pg_advisory_xact_lock(hashtextextended('tamal/folio-prefix/' || code.tenant_id || '/' || code.location_id, 0));
    with alphabet (ch, n) as (
      select substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', n, 1), n from generate_series(1, 36) n
    ), candidates (p, rank) as (
      select a.ch, a.n from alphabet a
      union all
      select a.ch || b.ch, 36 * a.n + b.n from alphabet a cross join alphabet b
    )
    select c.p into prefix from candidates c
    where not exists (select 1 from public.pos_device d
                      where d.tenant_id = code.tenant_id and d.location_id = code.location_id and d.folio_prefix = c.p)
    order by c.rank limit 1;
    if prefix is null then
      raise exception 'location % has used every folio prefix', code.location_id using errcode = '54000';
    end if;
    insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix,
                                   token_hash, paired_by, verifier_key_version)
    values (p_device_id, code.tenant_id, code.location_id, code.device_name, p_platform, p_app_version, prefix,
            p_token_hash, code.created_by, p_key_version);
  end if;

  if code.device_id is null then
    update public.device_pairing_code d set used_at = now(), device_id = p_device_id where d.id = code.id;
  end if;
  perform app.pairing_succeeded(p_address);

  select d.* into dev from public.pos_device d where d.id = p_device_id;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, after, request_id)
  values (dev.tenant_id, code.created_by, 'user', 'pos', 'device.paired', 'pos_device', dev.id,
          jsonb_build_object('location_id', dev.location_id, 'name', dev.name, 'folio_prefix', dev.folio_prefix,
                             'platform', dev.platform, 'app_version', dev.app_version, 'pairing_code_id', code.id,
                             'how', how),
          p_request_id);

  outcome := 'paired';
  device_name := dev.name;
  folio_prefix := dev.folio_prefix;
  paired_at := dev.paired_at;
  paired_by := dev.paired_by;
  tenant_id := dev.tenant_id;
  location_id := dev.location_id;
  verifier_key_salt := dev.verifier_key_salt;
  verifier_key_version := dev.verifier_key_version;
  select t.name into tenant_name from public.tenant t where t.id = dev.tenant_id;
  select l.name into location_name from public.location l where l.tenant_id = dev.tenant_id and l.id = dev.location_id;
end
$$;
revoke all on function app.pair_device(text, text, uuid, app.device_platform, text, text, smallint, text) from public;
grant execute on function app.pair_device(text, text, uuid, app.device_platform, text, text, smallint, text) to service_role;
