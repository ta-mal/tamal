-- TM-272, TM-273, TM-274. Layer: integrity. The three findings of the TM-265 security review:
-- the ceiling on wrong pairing codes cannot hold back a restaurant that made no mistake (272), a
-- PIN that a colleague already uses is reported to a limited number of tries and logged (273),
-- and a device id stays with the tenant and location it was first paired to (274). Rows are
-- written as postgres unless a test runs as service_role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000002'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000002'''
\set B1 '''b1b1b1b1-0000-7000-8000-000000000001'''
\set U1 '''11111111-1111-4111-8111-111111111111'''
\set U2 '''22222222-2222-4222-8222-222222222222'''
\set ANA '''57aff000-0000-7000-8000-000000000001'''
\set LUIS '''57aff000-0000-7000-8000-000000000002'''
\set PEPE '''57aff000-0000-7000-8000-0000000000b1'''
\set DEV '''de71ce00-0000-7000-8000-0000000000a1'''

insert into public.tenant (id, name) values (:TA, 'Tenant A'), (:TB, 'Tenant B');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City'),
  (:TB, :B1, 'B uno', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U1, 'Laura'), (:U2, 'Jorge');

create function pg_temp.attempt(r text, stmt text) returns text language plpgsql as $$
begin
  execute format('set local role %I', r);
  begin
    execute stmt;
    reset role;
    return 'OK';
  exception when others then
    reset role;
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $$;
create function pg_temp.h(x text) returns text language sql as $$ select encode(sha256(x::bytea), 'hex') $$;

-- 272: wrong pairing codes --------------------------------------------------------------------------
delete from public.device_pairing_failure;
create function pg_temp.addr(x text) returns text language sql as $$ select encode(sha256(x::bytea), 'hex') $$;
create function pg_temp.fail_at(x text, ago interval) returns void language sql as $$
  insert into public.device_pairing_failure (address, failed_at) values (pg_temp.addr(x), now() - ago) $$;

-- 199 wrong codes from 199 addresses: below the ceiling, an address with mistakes still has its five
insert into public.device_pairing_failure (address, failed_at)
  select pg_temp.addr('n' || n), now() - case when n = 1 then interval '9 minutes' else interval '4 minutes' end
  from generate_series(1, 198) n;
select pg_temp.fail_at('typo', '2 minutes');
select is(app.pairing_wait(pg_temp.addr('typo')), 0, 'below the ceiling an address with a wrong code may try again');
-- the two hundredth: the ceiling is reached
select pg_temp.fail_at('n200', '3 minutes');
select is(app.pairing_wait(pg_temp.addr('fresh')), 0,
          'at the ceiling an address with no wrong code still pairs: a flood cannot block a restaurant that made no mistake');
select is(app.pairing_wait(pg_temp.addr('typo')), 60,
          'an address with a wrong code waits until the ceiling clears (the oldest failure is nine minutes old)');
select is(app.pairing_wait(pg_temp.addr('n200')), 60, 'every address with a wrong code waits the same way');
-- when its own wrong code is older than the window would let the ceiling clear, it waits only for its own
update public.device_pairing_failure set failed_at = now() - interval '9 minutes 50 seconds' where address = pg_temp.addr('typo');
select is(app.pairing_wait(pg_temp.addr('typo')), 10, 'or until its own wrong codes leave the window, if that comes first');
select is(app.pairing_wait(pg_temp.addr('typo'), 5, '10 minutes', 202), 0, 'the ceiling is still a setting');
-- five wrong codes from one address: the address limit decides, flood or not
select pg_temp.fail_at('five', '8 minutes'), pg_temp.fail_at('five', '1 minute'), pg_temp.fail_at('five', '1 minute'),
       pg_temp.fail_at('five', '1 minute'), pg_temp.fail_at('five', '1 minute');
select is(app.pairing_wait(pg_temp.addr('five')), 120, 'five wrong codes from one address: it waits until the oldest is ten minutes old');
delete from public.device_pairing_failure;
select pg_temp.fail_at('typo', '2 minutes');
select is(app.pairing_wait(pg_temp.addr('typo')), 0, 'with no flood one wrong code holds nobody back');
select app.pairing_succeeded(pg_temp.addr('typo'));
select is(app.pairing_wait(pg_temp.addr('typo')), 0, 'and a right code forgets it');
select is(pg_temp.attempt('service_role', $$select app.pairing_wait(repeat('1', 64)), app.pairing_failed(repeat('1', 64)), app.pairing_wait(repeat('1', 64))$$),
          'OK', 'the backend still counts pairing tries with the privileges it has');
select ok(not has_function_privilege('authenticated', 'app.pairing_wait(text, int, interval, int)', 'execute'), 'a session still cannot');

-- 274: a device id stays where it was paired ---------------------------------------------------------
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  (:DEV, :TA, :A1, 'Caja 1', 'ios', '1.0.0', 'A', pg_temp.h('token-1'), :U1);
insert into public.device_pairing_code (id, tenant_id, location_id, code_hash, expires_at, created_by) values
  ('c0de0000-0000-7000-8000-0000000000a1', :TA, :A1, pg_temp.h('111111'), now() + interval '10 minutes', :U1),
  ('c0de0000-0000-7000-8000-0000000000a2', :TA, :A2, pg_temp.h('222222'), now() + interval '10 minutes', :U1),
  ('c0de0000-0000-7000-8000-0000000000b1', :TB, :B1, pg_temp.h('333333'), now() + interval '10 minutes', :U1);
select lives_ok($$update public.device_pairing_code set used_at = now(), device_id = 'de71ce00-0000-7000-8000-0000000000a1' where id = 'c0de0000-0000-7000-8000-0000000000a1'$$,
  'a code of the device''s own location pairs it');
select throws_ok($$update public.device_pairing_code set used_at = now(), device_id = 'de71ce00-0000-7000-8000-0000000000a1' where id = 'c0de0000-0000-7000-8000-0000000000a2'$$,
  '23503', null, 'a code of another location of the same restaurant cannot be spent by a device paired elsewhere');
select throws_ok($$update public.device_pairing_code set used_at = now(), device_id = 'de71ce00-0000-7000-8000-0000000000a1' where id = 'c0de0000-0000-7000-8000-0000000000b1'$$,
  '23503', null, 'nor a code of another restaurant');
select throws_ok($$update public.pos_device set location_id = 'a2a2a2a2-0000-7000-8000-000000000002' where id = 'de71ce00-0000-7000-8000-0000000000a1'$$,
  '42501', 'pos_device.location_id cannot change once written', 'a device does not move to another location');
select throws_ok($$update public.pos_device set tenant_id = 'bbbbbbbb-0000-7000-8000-000000000002', location_id = 'b1b1b1b1-0000-7000-8000-000000000001' where id = 'de71ce00-0000-7000-8000-0000000000a1'$$,
  '42501', null, 'nor to another restaurant');
select throws_ok($$update public.pos_device set id = gen_random_uuid() where id = 'de71ce00-0000-7000-8000-0000000000a1'$$,
  '42501', null, 'and keeps its id');
select throws_ok($$insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
  values ('de71ce00-0000-7000-8000-0000000000a1', 'bbbbbbbb-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001', 'Caja 1', 'ios', '1.0.0', 'A', pg_temp.h('token-b'), '11111111-1111-4111-8111-111111111111')$$,
  '23505', null, 'the same id cannot be paired as a second device of another restaurant');
select throws_ok($$insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
  values ('de71ce00-0000-7000-8000-0000000000a1', 'aaaaaaaa-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002', 'Caja 1', 'ios', '1.0.0', 'P', pg_temp.h('token-p'), '11111111-1111-4111-8111-111111111111')
  on conflict (id) do update set location_id = excluded.location_id, token_hash = excluded.token_hash, verifier_key_salt = default, revoked_at = null$$,
  '42501', 'pos_device.location_id cannot change once written', 'an upsert cannot move it either');
select is(pg_temp.attempt('service_role', $$delete from public.device_pairing_code where device_id = 'de71ce00-0000-7000-8000-0000000000a1'$$), 'OK', 'the backend deletes the code it used');
select is(pg_temp.attempt('service_role', $$delete from public.pos_device where id = 'de71ce00-0000-7000-8000-0000000000a1'$$),
          'ERR 42501 permission denied for table pos_device', 'but never a device: un-pairing sets revoked_at, so the id is never free for another place');
-- un-paired and paired again with a new code of the same location: allowed (contract 5.8)
update public.pos_device set revoked_at = now() where id = :DEV;
create temp table salt_before as select verifier_key_salt as salt from public.pos_device where id = :DEV;
select lives_ok($$update public.pos_device set token_hash = pg_temp.h('token-2'), verifier_key_salt = default, revoked_at = null where id = 'de71ce00-0000-7000-8000-0000000000a1'$$,
  'a device un-paired at its location pairs there again');
select isnt((select verifier_key_salt from public.pos_device where id = :DEV), (select salt from salt_before), 'with a new salt');
select is(pg_temp.attempt('service_role', $$insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, used_at, device_id)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', encode(sha256('444444'::bytea), 'hex'), now() + interval '10 minutes', '11111111-1111-4111-8111-111111111111', now(), 'de71ce00-0000-7000-8000-0000000000a1')$$),
  'OK', 'the backend writes a used code of the device''s own location');

-- 273: PIN collisions --------------------------------------------------------------------------------
insert into public.staff (id, tenant_id, display_name, pos_role) values
  (:ANA, :TA, 'Ana', 'waiter'), (:LUIS, :TA, 'Luis', 'cashier'), (:PEPE, :TB, 'Pepe', 'waiter');
insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values
  (:TA, :ANA, :A1, '\xaa'), (:TA, :LUIS, :A1, null), (:TA, :LUIS, :A2, null), (:TB, :PEPE, :B1, null);

create function pg_temp.set_pin(who uuid, by uuid, locs uuid[], lookups bytea[]) returns text language sql as $$
  select r.outcome || ':' || r.retry_after from app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', who, by, locs, lookups) r $$;
create function pg_temp.lookups(who uuid) returns text language sql as $$
  select string_agg(coalesce(encode(pin_lookup, 'hex'), '-'), ',' order by location_id) from public.staff_location where staff_id = who $$;

select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xbb', '\xbc']::bytea[]), 'set:0', 'a free PIN is set');
select is(pg_temp.lookups(:LUIS), 'bb,bc', 'at every location of the person');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xbb', '\xbc']::bytea[]), 'set:0', 'setting the same PIN again collides with nobody');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]), 'pin_taken:0', 'a PIN a colleague uses is refused');
select is(pg_temp.lookups(:LUIS), 'bb,bc', 'and nothing changes, at no location');
select is((select count(*) from public.audit_log where action = 'staff.pin_collision'), 1::bigint, 'the collision is logged');
select is((select actor_user_id || ' ' || actor_kind || ' ' || entity_type || ' ' || entity_id || ' ' || (after -> 'location_ids')::text
           from public.audit_log where action = 'staff.pin_collision'),
          '11111111-1111-4111-8111-111111111111 user staff 57aff000-0000-7000-8000-000000000002 ["a1a1a1a1-0000-7000-8000-000000000001"]',
          'with who tried, for whom, and at which location');
select is((select string_agg(k, ',') from public.audit_log l, jsonb_object_keys(l.after) k
           where l.action = 'staff.pin_collision' and l.before is null), 'location_ids',
          'the log names neither the colleague nor the PIN: only the locations');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]) || pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[])
          || pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]) || pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]),
          'pin_taken:0pin_taken:0pin_taken:0pin_taken:0', 'five collisions in a day are answered');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]), 'wait:86400',
          'the sixth try waits until the oldest of the five is a day old');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xdd', '\xde']::bytea[]), 'wait:86400',
          'so does a free PIN: while it waits, the answer says nothing about which PINs are used');
select is(pg_temp.lookups(:LUIS), 'bb,bc', 'nothing was set while waiting');
select is((select count(*) from public.audit_log where action = 'staff.pin_collision'), 5::bigint, 'a refused try is not a collision');
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1, :A2]::uuid[], array['\xdd', '\xde']::bytea[]), 'set:0', 'another manager is not held back');
select is((select r.outcome from app.set_pin_lookups(:TA, :LUIS, :U1, array[:A1, :A2]::uuid[], array['\xdd', '\xde']::bytea[], 6) r), 'set', 'the limit is a setting');
select is((select r.outcome || ':' || r.retry_after from app.set_pin_lookups(:TA, :LUIS, :U1, array[:A1, :A2]::uuid[], array['\xdd', '\xde']::bytea[], 5, '1 hour') r), 'wait:3600', 'and so is the window');
-- collisions older than the window do not count
insert into public.audit_log (tenant_id, ts, actor_user_id, actor_kind, action, entity_type, entity_id, after)
  select :TA, now() - interval '25 hours', :U2, 'user', 'staff.pin_collision', 'staff', :LUIS, '{}' from generate_series(1, 5);
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1, :A2]::uuid[], array['\xee', '\xef']::bytea[]), 'set:0', 'collisions older than a day are forgotten');
-- a manager of another restaurant is counted there only
insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, after)
  select :TB, :U2, 'user', 'staff.pin_collision', 'staff', :PEPE, '{}' from generate_series(1, 5);
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1, :A2]::uuid[], array['\xbb', '\xbc']::bytea[]), 'set:0', 'collisions in another restaurant do not count here');
-- an archived colleague's PIN can be taken
update public.staff set is_active = false where id = :ANA;
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1, :A2]::uuid[], array['\xaa', '\xbc']::bytea[]), 'set:0', 'the PIN of an archived person is free');
update public.staff_location set pin_lookup = null where staff_id = :LUIS;
update public.staff set is_active = true where id = :ANA;

-- what the function refuses outright
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '11111111-1111-4111-8111-111111111111', array['a1a1a1a1-0000-7000-8000-000000000001']::uuid[], array['\x01', '\x02']::bytea[])$$,
  '22023', null, 'one lookup per location');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '11111111-1111-4111-8111-111111111111', array[]::uuid[], array[]::bytea[])$$,
  '22023', null, 'at least one');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '11111111-1111-4111-8111-111111111111', array['a1a1a1a1-0000-7000-8000-000000000001']::uuid[], array[null]::bytea[])$$,
  '22023', null, 'no empty lookup');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '11111111-1111-4111-8111-111111111111', array['a1a1a1a1-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001']::uuid[], array['\x01', '\x02']::bytea[])$$,
  '22023', null, 'a location once');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', null, array['a1a1a1a1-0000-7000-8000-000000000001']::uuid[], array['\x01']::bytea[])$$,
  '22023', null, 'someone sets it');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', '11111111-1111-4111-8111-111111111111', array['a2a2a2a2-0000-7000-8000-000000000002']::uuid[], array['\x01']::bytea[])$$,
  'P0002', null, 'only at a location the person is linked to');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-0000000000b1', '11111111-1111-4111-8111-111111111111', array['b1b1b1b1-0000-7000-8000-000000000001']::uuid[], array['\x01']::bytea[])$$,
  'P0002', null, 'and only a person of the restaurant named');

-- the function is the backend's only way to change a PIN lookup
select is(pg_temp.attempt('service_role', $$update public.staff_location set pin_lookup = '\xaa' where staff_id = '57aff000-0000-7000-8000-000000000002'$$),
          'ERR 42501 permission denied for table staff_location', 'the backend cannot write a lookup around the limit');
select is(pg_temp.attempt('service_role', $$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '22222222-2222-4222-8222-222222222222', array['a1a1a1a1-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002']::uuid[], array['\x5a', '\x5b']::bytea[])$$),
          'OK', 'it sets PINs through the function');
select is(pg_temp.lookups(:LUIS), '5a,5b', 'which wrote them');
select is(pg_temp.attempt('service_role', $$update public.staff set is_active = false where id = '57aff000-0000-7000-8000-000000000002'$$), 'OK',
          'archiving a person still updates the links (the mirror column stays writable)');
select is((select bool_or(staff_is_active) from public.staff_location where staff_id = :LUIS), false, 'and marks them');
select is(pg_temp.attempt('service_role', $$insert into public.staff_location (tenant_id, staff_id, location_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002')$$),
          'OK', 'the backend still links a person to a location');
select is(pg_temp.attempt('service_role', $$update public.staff_location set location_id = location_id, updated_at = now() where staff_id = '57aff000-0000-7000-8000-000000000001'$$),
          'OK', 'and updates the other columns of a link');
select ok(has_function_privilege('service_role', 'app.set_pin_lookups(uuid, uuid, uuid, uuid[], bytea[], int, interval)', 'execute'), 'the backend runs it');
select ok(not has_function_privilege('authenticated', 'app.set_pin_lookups(uuid, uuid, uuid, uuid[], bytea[], int, interval)', 'execute')
          and not has_function_privilege('anon', 'app.set_pin_lookups(uuid, uuid, uuid, uuid[], bytea[], int, interval)', 'execute'), 'a session does not');

select * from finish();
rollback;
