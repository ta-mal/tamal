-- TM-141: pairing a device by QR (contract v0.5, section 5.8). Layer: integrity and access.
-- app.create_pairing_code: an account with devices.manage (its membership, not only its claims),
-- a location in its scope, never a PIN session; the token is kept only as its SHA-256, with the
-- device's name, 5 minutes; old codes are kept a day after they expired or were used.
-- app.pairing_code_lookup and app.pair_device (the backend's): the address limit first, only
-- unknown codes counted, one device per code (the same device again after a lost answer, with
-- the same salt), device_id_taken for a device id of another place or one still paired (nothing
-- spent, nothing counted), folio prefixes in order and never reused, the audit row.
-- Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-0000000000a9'''
\set TB '''bbbbbbbb-0000-7000-8000-0000000000b9'''
\set A1 '''a1a1a1a1-0000-7000-8000-0000000000a9'''
\set A2 '''a2a2a2a2-0000-7000-8000-0000000000a9'''
\set B1 '''b1b1b1b1-0000-7000-8000-0000000000b9'''
\set OWN '''11111111-1111-4111-8111-1111111111a9'''
\set MGR '''22222222-2222-4222-8222-2222222222a9'''
\set CASH '''33333333-3333-4333-8333-3333333333a9'''
\set BOWN '''44444444-4444-4444-8444-4444444444b9'''
\set D1 '''de71ce00-0000-7000-8000-0000000000d1'''
\set D2 '''de71ce00-0000-7000-8000-0000000000d2'''
\set D3 '''de71ce00-0000-7000-8000-0000000000d3'''
\set DB '''de71ce00-0000-7000-8000-0000000000db'''
\set DOLD '''de71ce00-0000-7000-8000-0000000000d0'''

-- TM-305: only a tenant with saved settings gets a QR; TA saved them, TB (never) did not.
insert into public.tenant (id, name, settings) values (:TA, 'Taquería QR', app.starter_settings());
insert into public.tenant (id, name) values (:TB, 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City'),
  (:TB, :B1, 'Lejos', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:MGR, 'Gerente'), (:CASH, 'Cajero'), (:BOWN, 'Otro dueño');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :MGR, 'manager', array[:A1]::uuid[], false),
  (:TA, :CASH, 'cashier', null, true), (:TB, :BOWN, 'owner', null, true);

create function pg_temp.h(x text) returns text language sql as $$ select encode(sha256(x::bytea), 'hex') $$;

-- app.create_pairing_code as an account with these claims: 'OK', 'COLLISION' or 'ERR <sqlstate>'
create function pg_temp.make(who uuid, tenant uuid, app_role text, locs jsonb, sess text, loc uuid, code text,
                             device_name text default 'Caja 2') returns text language plpgsql as $$
declare
  r record;
  hashed constant text := pg_temp.h(code);  -- before the role changes: pg_temp is postgres's
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', tenant, 'app_user_id', who,
    'app_role', app_role, 'session', sess, 'location_ids', locs)::text, true);
  set local role authenticated;
  begin
    select * into r from app.create_pairing_code(loc, hashed, device_name);
    reset role;
    return case when r.code_id is null then 'COLLISION' else 'OK' end;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

-- app.pair_device as the backend: '<outcome>' or 'ERR <sqlstate> <message>'. The device's retry
-- secret is 'retry:<device id>' unless the test names another.
create function pg_temp.pair(code text, dev uuid, tok text, addr text default 'here', key_version smallint default 1,
                             secret text default null)
returns text language plpgsql as $$
declare
  r record;
  code_hash constant text := pg_temp.h(code);
  address constant text := pg_temp.h(addr);
  token_hash constant text := pg_temp.h(tok);
  retry_hash constant text := pg_temp.h(coalesce(secret, 'retry:' || dev));
begin
  set local role service_role;
  begin
    select * into r from app.pair_device(code_hash, address, dev, 'android', '1.2.0', token_hash,
                                         key_version, 'req-' || tok, retry_hash);
    reset role;
    return r.outcome;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $$;

create function pg_temp.look(code text, addr text default 'here') returns text language plpgsql as $$
declare
  r record;
  code_hash constant text := pg_temp.h(code);
  address constant text := pg_temp.h(addr);
begin
  set local role service_role;
  select * into r from app.pairing_code_lookup(code_hash, address);
  reset role;
  return r.outcome || coalesce(':' || r.tenant_name || '/' || r.location_name, '');
end $$;

create function pg_temp.failures(addr text) returns bigint language sql as $$
  select count(*) from public.device_pairing_failure where address = pg_temp.h(addr) and forgiven_at is null $$;

-- Who may create a pairing QR -------------------------------------------------------------------
select is(pg_temp.make(:OWN, :TA, 'owner', 'null', 'account', :A1, 'qr-owner'), 'OK', 'an owner makes a pairing QR');
select is((select array[tenant_id::text, location_id::text, created_by::text, device_name]
           from public.device_pairing_code where code_hash = pg_temp.h('qr-owner')),
          array[:TA, :A1, :OWN, 'Caja 2'],
          'for the claimed tenant and the location, by the account of the claims, with the device''s name');
select is((select expires_at - created_at from public.device_pairing_code where code_hash = pg_temp.h('qr-owner')),
          interval '5 minutes', 'good for 5 minutes');
select is(pg_temp.make(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :A1, 'qr-mgr'), 'OK',
          'a manager makes one for a location of theirs');
select is(pg_temp.make(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :A2, 'qr-mgr-2'), 'ERR P0002',
          'not for a location outside their scope (404)');
select is(pg_temp.make(:MGR, :TA, 'manager', jsonb_build_array(:A1, :A2), 'account', :A2, 'qr-mgr-3'), 'ERR P0002',
          'the membership decides the scope, not claims that name more locations');
select is(pg_temp.make(:CASH, :TA, 'cashier', 'null', 'account', :A1, 'qr-cash'), 'ERR 42501', 'a cashier cannot');
select is(pg_temp.make(:CASH, :TA, 'owner', 'null', 'account', :A1, 'qr-forged'), 'ERR 42501',
          'the membership decides the role, not a claim that says owner');
select is(pg_temp.make(:OWN, :TA, 'owner', 'null', 'pin', :A1, 'qr-pin'), 'ERR 42501', 'a PIN session never can');
select is(pg_temp.make(:OWN, :TA, 'owner', 'null', 'account', :B1, 'qr-other'), 'ERR P0002',
          'another tenant''s location is not found');
select is(pg_temp.make(:BOWN, :TA, 'owner', 'null', 'account', :A1, 'qr-tenant'), 'ERR 42501',
          'an account is a member of the claimed tenant or it cannot');
select is(pg_temp.make(:BOWN, :TB, 'owner', 'null', 'account', :B1, 'qr-unsaved'), 'ERR P0001',
          'TM-305: a tenant whose settings were never saved gets no QR');
select is(pg_temp.make(:BOWN, :TB, 'owner', 'null', 'account', gen_random_uuid(), 'qr-unsaved-2'), 'ERR P0002',
          'but a location that is not theirs is answered first');
select is((select count(*) from public.device_pairing_code where tenant_id = :TB), 0::bigint, 'and nothing is stored for it');
update public.tenant set settings = '{"default_tax_rate": "0.08", "tip_presets_pct": []}' where id = :TB;
select is(pg_temp.make(:BOWN, :TB, 'owner', 'null', 'account', :B1, 'qr-unsaved'), 'ERR P0001',
          'settings that lack the reason lists are not saved');
update public.tenant set settings = app.settings_view('{"default_tax_rate": "0.08"}') where id = :TB;
select is(pg_temp.make(:BOWN, :TB, 'owner', 'null', 'account', :B1, 'qr-saved-later'), 'OK',
          'a tenant that saved (the border zone, with the starter lists) gets one');
delete from public.device_pairing_code where tenant_id = :TB;
select is(pg_temp.make(:OWN, :TA, 'owner', 'null', 'account', :A1, 'qr-owner'), 'COLLISION',
          'a token already stored answers a collision, and the backend draws another');
select is(pg_temp.make(:OWN, :TA, 'owner', 'null', 'account', :A1, 'qr-blank', ' '), 'ERR 23514', 'a device has a name');
select is(pg_temp.make(:OWN, :TA, 'owner', 'null', 'account', :A1, 'qr-long', repeat('x', 121)), 'ERR 23514',
          'of at most 120 characters');
select is((select count(*) from public.device_pairing_code where tenant_id = :TA), 2::bigint, 'nothing else was stored');
select is((select count(*) from public.device_pairing_code where code_hash in (pg_temp.h('qr-blank'), pg_temp.h('qr-cash'))),
          0::bigint, 'and only hashes are stored');
-- A new QR removes the codes of any tenant that expired or were used more than a day ago. Newer
-- ones stay, so an old QR still answers 'expired' (410) or 'used' (409), never a counted 'invalid'.
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:DOLD, :TB, :B1, 'Caja vieja', 'web', '1.0.0', 'Z', pg_temp.h('t-old'), :BOWN);
update public.device_pairing_code set expires_at = now() - interval '1 minute' where code_hash = pg_temp.h('qr-mgr');
insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name, used_at, device_id) values
  (:TB, :B1, pg_temp.h('gone-expired'), now() - interval '2 days', :BOWN, 'Vencida', null, null),
  (:TB, :B1, pg_temp.h('gone-used'), now() - interval '23 hours 59 minutes', :BOWN, 'Usada ayer',
   now() - interval '1 day 1 minute', :DOLD),
  (:TB, :B1, pg_temp.h('kept-used'), now() + interval '2 minutes', :BOWN, 'Usada hoy', now() - interval '1 minute', :DOLD);
select is(pg_temp.make(:OWN, :TA, 'owner', 'null', 'account', :A1, 'qr-next'), 'OK', 'another QR');
select is((select string_agg(device_name, ',' order by device_name) from public.device_pairing_code
           where code_hash in (pg_temp.h('qr-owner'), pg_temp.h('qr-mgr'), pg_temp.h('gone-expired'),
                               pg_temp.h('gone-used'), pg_temp.h('kept-used'))),
          'Caja 2,Caja 2,Usada hoy',
          'codes expired or used more than a day ago are removed; live ones and those of the last day stay');
select is(pg_temp.look('qr-mgr', 'old-qr'), 'expired', 'a QR that expired a minute ago is still expired after a new QR');
select is(pg_temp.pair('kept-used', :D2, 't-late', 'old-qr'), 'used', 'and a code another device used is still used');
select is(pg_temp.failures('old-qr'), 0::bigint, 'neither counts as a wrong code');

-- Pairing --------------------------------------------------------------------------------------------
insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name) values
  (:TA, :A1, pg_temp.h('c1'), now() + interval '5 minutes', :MGR, 'Caja 1'),
  (:TA, :A1, pg_temp.h('c2'), now() + interval '5 minutes', :OWN, 'Barra'),
  (:TA, :A2, pg_temp.h('c-a2'), now() + interval '5 minutes', :OWN, 'Polanco 1'),
  (:TA, :A1, pg_temp.h('old'), now() - interval '1 second', :OWN, 'Vieja'),
  (:TB, :B1, pg_temp.h('cb'), now() + interval '5 minutes', :BOWN, 'Caja B');

select is(pg_temp.look('c1'), 'ok:Taquería QR/Centro', 'a look answers the restaurant and the location');
select is(pg_temp.look('c1'), 'ok:Taquería QR/Centro', 'and spends nothing');
select is(pg_temp.look('nope', 'looker'), 'invalid', 'an unknown code looked up is invalid');
select is(pg_temp.failures('looker'), 1::bigint, 'and counted for the address');
select is(pg_temp.look('old', 'looker'), 'expired', 'an expired code is expired');
select is(pg_temp.failures('looker'), 1::bigint, 'and not counted: it was real');

select is(pg_temp.pair('nope', :D1, 't0'), 'invalid', 'an unknown code does not pair');
select is(pg_temp.failures('here'), 1::bigint, 'and counts for the address');
select is(pg_temp.pair('old', :D1, 't0'), 'expired', 'an expired code does not pair');
select is(pg_temp.failures('here'), 1::bigint, 'and does not count');

select is(pg_temp.pair('c1', :D1, 't1'), 'paired', 'a new device pairs with a live code');
select is((select array[tenant_id::text, location_id::text, name, folio_prefix, token_hash, paired_by::text, platform::text,
                        app_version, verifier_key_version::text, (revoked_at is null)::text]
           from public.pos_device where id = :D1),
          array[:TA, :A1, 'Caja 1', 'A', pg_temp.h('t1'), :MGR, 'android', '1.2.0', '1', 'true'],
          'at the code''s location, named on the phone, the first prefix, the token''s hash, paired by who made the QR');
select is((select array[(used_at is not null)::text, device_id::text] from public.device_pairing_code where code_hash = pg_temp.h('c1')),
          array['true', :D1], 'the code is spent by that device');
select is(pg_temp.failures('here'), 0::bigint, 'a right code forgets the address''s wrong ones');
select is((select array[actor_user_id::text, actor_kind::text, channel::text, entity_type, after ->> 'folio_prefix', after ->> 'how', request_id]
           from public.audit_log where tenant_id = :TA and action = 'device.paired' and entity_id = :D1),
          array[:MGR, 'user', 'pos', 'pos_device', 'A', 'new', 'req-t1'], 'and it is in the audit log, without the token');
select is((select count(*) from public.audit_log where tenant_id = :TA and after::text like '%' || pg_temp.h('t1') || '%'),
          0::bigint, 'not even its hash');

create temp table salt_before as select verifier_key_salt salt from public.pos_device where id = :D1;
select is(pg_temp.pair('c1', :D1, 't1-again'), 'paired', 'the same device with the same code pairs again (a lost answer)');
select is((select array[token_hash, folio_prefix] from public.pos_device where id = :D1), array[pg_temp.h('t1-again'), 'A'],
          'with a new token');
select is((select verifier_key_salt from public.pos_device where id = :D1), (select salt from salt_before),
          'and the same salt: the same verifier key');
-- #321: the repeat proves it is the first device with the retry secret of the request that spent the code
select is((select retry_hash from public.device_pairing_code where code_hash = pg_temp.h('c1')), pg_temp.h('retry:' || :D1),
          'the code keeps the SHA-256 of the retry secret that spent it');
select is(pg_temp.pair('c1', :D1, 't-thief', 'here', 1::smallint, 'a guess'), 'retry_refused',
          'the same device id with another retry secret does not pair again');
select is((select token_hash from public.pos_device where id = :D1), pg_temp.h('t1-again'),
          'and the real device keeps its token');
select is(pg_temp.failures('here'), 0::bigint, 'nor is it a wrong code: the code was real');
select is((select count(*) from public.audit_log where tenant_id = :TA and request_id = 'req-t-thief'), 0::bigint,
          'nothing is written for it');
insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
  values (:TA, :A1, pg_temp.h('bad-retry'), now() + interval '5 minutes', :OWN, 'Mala');
select throws_ok($$update public.device_pairing_code set retry_hash = 'not a hash' where code_hash = encode(sha256('bad-retry'), 'hex')$$,
                 '23514', null, 'a retry hash is a SHA-256 in hex');
-- A code spent without a retry hash (before #321) pairs no one again: a repeat cannot prove anything.
update public.device_pairing_code set used_at = now(), device_id = :D1 where code_hash = pg_temp.h('bad-retry');
select is(pg_temp.pair('bad-retry', :D1, 't-no-hash'), 'retry_refused', 'a code spent with no retry hash pairs no one again');
select is(pg_temp.pair('c1', :D2, 't-other'), 'used', 'another device cannot use a spent code');
select is(pg_temp.look('c1'), 'used', 'and a look says it is used');
select is((select count(*) from public.pos_device where id = :D2), 0::bigint, 'nothing was made for it');
select is(pg_temp.failures('here'), 0::bigint, 'a used code does not count');

select is(pg_temp.pair('c2', :D2, 't2'), 'paired', 'a second device pairs with another code');
select is((select array[folio_prefix, name] from public.pos_device where id = :D2), array['B', 'Barra'], 'and gets the next prefix');

-- A fresh QR cannot take over an active device (device ids are not secret) -------------------------
insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
  values (:TA, :A1, pg_temp.h('c-take'), now() + interval '5 minutes', :OWN, 'Intrusa');
select is(pg_temp.pair('c-take', :D2, 't-takeover'), 'device_id_taken',
          'a new code of its own location cannot re-pair a device that is still paired');
select is((select array[token_hash, name, (revoked_at is null)::text] from public.pos_device where id = :D2),
          array[pg_temp.h('t2'), 'Barra', 'true'], 'which keeps its token and its name');
select is((select used_at from public.device_pairing_code where code_hash = pg_temp.h('c-take')), null, 'the code is not spent');
select is(pg_temp.failures('here'), 0::bigint, 'nor counted');

-- A device id of another place ------------------------------------------------------------------------
select is(pg_temp.pair('c-a2', :D1, 't-moved'), 'device_id_taken', 'a device paired at Centro cannot take Polanco''s code');
select is((select array[location_id::text, token_hash] from public.pos_device where id = :D1), array[:A1, pg_temp.h('t1-again')],
          'it stays where it was, with its token');
select is((select used_at from public.device_pairing_code where code_hash = pg_temp.h('c-a2')), null, 'the code is not spent');
select is(pg_temp.failures('here'), 0::bigint, 'nor is it counted');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:DB, :TB, :B1, 'Caja B', 'web', '1.0.0', 'A', pg_temp.h('tb'), :BOWN);
select is(pg_temp.pair('c-a2', :DB, 't-tenant'), 'device_id_taken', 'nor a device id of another restaurant');
select is(pg_temp.pair('c-a2', :D3, 't3'), 'paired', 'with a new id, the same code pairs');
select is((select array[location_id::text, folio_prefix] from public.pos_device where id = :D3), array[:A2, 'A'],
          'prefixes are per location');

-- Un-paired, then paired again ------------------------------------------------------------------------
update public.pos_device set revoked_at = now() where id = :D1;
select is(pg_temp.pair('c1', :D1, 't1-third'), 'used', 'an un-paired device cannot come back with the code it used');
insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
  values (:TA, :A1, pg_temp.h('c3'), now() + interval '5 minutes', :OWN, 'Caja 1 nueva');
select is(pg_temp.pair('c3', :D1, 't1-new', 'here', 2::smallint), 'paired', 'with a new code of its location it pairs again');
select is((select array[(revoked_at is null)::text, name, folio_prefix, token_hash, verifier_key_version::text, paired_by::text]
           from public.pos_device where id = :D1),
          array['true', 'Caja 1 nueva', 'A', pg_temp.h('t1-new'), '2', :OWN],
          'active, renamed, its own prefix, a new token, the current secret version');
select isnt((select verifier_key_salt from public.pos_device where id = :D1), (select salt from salt_before), 'and a new salt');
select is((select after ->> 'how' from public.audit_log where tenant_id = :TA and action = 'device.paired' and entity_id = :D1
           and request_id = 'req-t1-new'), 're-paired', 'the audit log says how');

-- Folio prefixes: A-Z, then 0-9, then two characters, never reused ---------------------------------------
insert into public.pos_device (tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by, revoked_at)
select :TA, :A2, 'Vieja ' || c, 'web', '1.0.0', c, pg_temp.h('old-' || c), :OWN, now()
from regexp_split_to_table('BCDEFGHIJKLMNOPQRSTUVWXYZ012345678', '') c;
insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name) values
  (:TA, :A2, pg_temp.h('p1'), now() + interval '5 minutes', :OWN, 'P1'),
  (:TA, :A2, pg_temp.h('p2'), now() + interval '5 minutes', :OWN, 'P2');
select is(pg_temp.pair('p1', 'de71ce00-0000-7000-8000-0000000000e1', 'tp1'), 'paired', 'one more device at Polanco');
select is((select folio_prefix from public.pos_device where id = 'de71ce00-0000-7000-8000-0000000000e1'), '9',
          'the last single character left, though the others are un-paired: a prefix is never reused');
select is(pg_temp.pair('p2', 'de71ce00-0000-7000-8000-0000000000e2', 'tp2'), 'paired', 'and another');
select is((select folio_prefix from public.pos_device where id = 'de71ce00-0000-7000-8000-0000000000e2'), 'AA', 'then two characters');

-- The address limit ------------------------------------------------------------------------------------
insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
  values (:TA, :A1, pg_temp.h('c4'), now() + interval '5 minutes', :OWN, 'Caja 4');
insert into public.device_pairing_failure (address, failed_at)
  select pg_temp.h('prober'), now() - interval '1 minute' from generate_series(1, 5);
select is(pg_temp.pair('c4', 'de71ce00-0000-7000-8000-0000000000e4', 't4', 'prober'), 'wait',
          'after five unknown codes an address waits, also with a right code');
select is((select used_at from public.device_pairing_code where code_hash = pg_temp.h('c4')), null, 'which is not spent');
select is(pg_temp.look('c4', 'prober'), 'wait', 'a look waits too');
select is(pg_temp.failures('prober'), 5::bigint, 'waiting adds no failure');
select ok((select retry_after between 1 and 540 from app.pairing_code_lookup(pg_temp.h('c4'), pg_temp.h('prober'))),
          'and says how long, until the oldest failure is ten minutes old');

-- Who may run what -----------------------------------------------------------------------------------
select ok(has_function_privilege('authenticated', 'app.create_pairing_code(uuid, text, text)', 'execute')
          and not has_function_privilege('anon', 'app.create_pairing_code(uuid, text, text)', 'execute'),
          'an account makes a pairing QR through its own function');
select ok(has_function_privilege('service_role', 'app.pair_device(text, text, uuid, app.device_platform, text, text, smallint, text, text)', 'execute')
          and has_function_privilege('service_role', 'app.pairing_code_lookup(text, text)', 'execute')
          and not has_function_privilege('authenticated', 'app.pair_device(text, text, uuid, app.device_platform, text, text, smallint, text, text)', 'execute')
          and not has_function_privilege('authenticated', 'app.pairing_code_lookup(text, text)', 'execute')
          and not has_function_privilege('anon', 'app.pair_device(text, text, uuid, app.device_platform, text, text, smallint, text, text)', 'execute'),
          'only the backend pairs and looks codes up');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' and p.proname = 'pair_device'), 1::bigint,
          'one pair_device: the one without a retry hash is gone (#321)');
select ok(not has_function_privilege('service_role', 'app.pairing_code_check(text, text, uuid, boolean)', 'execute')
          and not has_function_privilege('authenticated', 'app.pairing_code_check(text, text, uuid, boolean)', 'execute'),
          'the shared check runs only inside the two functions');

select * from finish();
rollback;
