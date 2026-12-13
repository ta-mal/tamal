-- TM-678 (#678, proposed): a spent code pairs again only the device it is still the code of.
--
-- Until now a repeat of a pairing (the code's own device, not un-paired, the same retry secret)
-- swapped the device's token whenever the code had not expired. After the device was un-paired
-- and paired again with a second code, the first code and its retry secret could still swap the
-- token the second pairing gave, for the rest of the first code's 5 minutes. Same device and
-- tenant, so low risk, but the second pairing is the one the manager made last.
--
-- `pos_device.pairing_code_id` (20261214220000_device_pairing_code_id.sql) names the code the
-- device was last paired with. A repeat with any other code is 'used' (409 pairing_code_used),
-- like a repeat after an un-pairing: it spends, counts and writes nothing. A repeat of the second
-- pairing (its answer was lost) still pairs.
--
-- 20261208233000_pairing_retry_proof.sql section 2, unchanged but for that condition. Same
-- signature, so `create or replace` keeps the grants.
create or replace function app.pair_device(
  p_code_hash text, p_address text, p_device_id uuid, p_platform app.device_platform, p_app_version text,
  p_token_hash text, p_key_version smallint, p_request_id text, p_retry_hash text,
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
  if p_retry_hash is null or p_retry_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'a pairing needs the SHA-256 of the device''s retry secret' using errcode = '22023';
  end if;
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
    -- un-paired since, or paired again with another code since (#678): this code is spent for it
    if dev.revoked_at is not null or dev.pairing_code_id is distinct from code.id then
      outcome := 'used';
      return;
    end if;
    if code.retry_hash is distinct from p_retry_hash then
      outcome := 'retry_refused';
      return;
    end if;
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
    update public.device_pairing_code d set used_at = now(), device_id = p_device_id, retry_hash = p_retry_hash
    where d.id = code.id;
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
revoke all on function app.pair_device(text, text, uuid, app.device_platform, text, text, smallint, text, text) from public;
grant execute on function app.pair_device(text, text, uuid, app.device_platform, text, text, smallint, text, text) to service_role;
