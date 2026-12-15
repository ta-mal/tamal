-- TM-272, TM-273, TM-274. Layer: integrity. The three findings of the TM-265 security review:
-- the ceiling on wrong pairing codes cannot hold back a restaurant that made no mistake (272), a
-- PIN that a colleague already uses is reported to a limited number of tries and logged, whether
-- it is set or an archived person is re-activated, per manager and per location (an owner only
-- per person) (273), and a device id stays with the tenant and location it was first paired to
-- (274); the backend can neither truncate those tables nor add triggers to them. Rows are written
-- as postgres unless a test runs as service_role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000002'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000002'''
\set B1 '''b1b1b1b1-0000-7000-8000-000000000001'''
\set U1 '''11111111-1111-4111-8111-111111111111'''
\set U2 '''22222222-2222-4222-8222-222222222222'''
\set U3 '''33333333-3333-4333-8333-333333333333'''
\set U4 '''44444444-4444-4444-8444-444444444444'''
\set U5 '''55555555-5555-4555-8555-555555555555'''
\set U6 '''66666666-6666-4666-8666-666666666666'''
\set ANA '''57aff000-0000-7000-8000-000000000001'''
\set LUIS '''57aff000-0000-7000-8000-000000000002'''
\set PEPE '''57aff000-0000-7000-8000-0000000000b1'''
\set MIA '''57aff000-0000-7000-8000-000000000003'''
\set EVA '''57aff000-0000-7000-8000-000000000004'''
\set NOE '''57aff000-0000-7000-8000-000000000005'''
\set U7 '''77777777-7777-4777-8777-777777777777'''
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
select ok(not has_function_privilege('authenticated', 'app.pairing_wait(text, int, interval, int, int)', 'execute'), 'a session still cannot');

-- 274: a device id stays where it was paired ---------------------------------------------------------
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  (:DEV, :TA, :A1, 'Caja 1', 'ios', '1.0.0', 'A', pg_temp.h('token-1'), :U1);
insert into public.device_pairing_code (id, tenant_id, location_id, code_hash, expires_at, created_by, device_name) values
  ('c0de0000-0000-7000-8000-0000000000a1', :TA, :A1, pg_temp.h('111111'), now() + interval '10 minutes', :U1, 'Caja'),
  ('c0de0000-0000-7000-8000-0000000000a2', :TA, :A2, pg_temp.h('222222'), now() + interval '10 minutes', :U1, 'Caja'),
  ('c0de0000-0000-7000-8000-0000000000b1', :TB, :B1, pg_temp.h('333333'), now() + interval '10 minutes', :U1, 'Caja');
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
select is(pg_temp.attempt('service_role', $$insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, used_at, device_id, device_name)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', encode(sha256('444444'::bytea), 'hex'), now() + interval '10 minutes', '11111111-1111-4111-8111-111111111111', now(), 'de71ce00-0000-7000-8000-0000000000a1', 'Caja')$$),
  'OK', 'the backend writes a used code of the device''s own location');

-- 273: PIN collisions --------------------------------------------------------------------------------
insert into public.staff (id, tenant_id, display_name, pos_role) values
  (:ANA, :TA, 'Ana', 'waiter'), (:LUIS, :TA, 'Luis', 'cashier'), (:PEPE, :TB, 'Pepe', 'waiter'), (:MIA, :TA, 'Mía', 'waiter'), (:EVA, :TA, 'Eva', 'kitchen');
insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values
  (:TA, :ANA, :A1, '\xaa'), (:TA, :LUIS, :A1, null), (:TA, :LUIS, :A2, null), (:TB, :PEPE, :B1, null), (:TA, :MIA, :A2, null), (:TA, :EVA, :A2, null);
-- who may set PINs: Laura, Jorge and Marta manage every location of A; Raúl only Centro; Sofía is
-- a waiter; Tomás manages B only
insert into public.app_user (id, name) values (:U3, 'Marta'), (:U4, 'Raúl'), (:U5, 'Sofía'), (:U6, 'Tomás');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :U1, 'manager', null, true), (:TA, :U2, 'owner', null, true), (:TA, :U3, 'manager', null, true),
  (:TA, :U4, 'manager', array[:A1]::uuid[], false), (:TA, :U5, 'waiter', null, true), (:TB, :U6, 'owner', null, true);

create function pg_temp.set_pin(who uuid, by uuid, locs uuid[], lookups bytea[]) returns text language sql as $$
  select r.outcome || ':' || r.retry_after from app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', who, by, locs, lookups) r $$;
create function pg_temp.reactivate(who uuid, by uuid) returns text language sql as $$
  select r.outcome || ':' || r.retry_after from app.reactivate_staff('aaaaaaaa-0000-7000-8000-000000000001', who, by) r $$;
create function pg_temp.lookups(who uuid) returns text language sql as $$
  select string_agg(coalesce(encode(pin_lookup, 'hex'), '-'), ',' order by location_id) from public.staff_location where staff_id = who $$;
create function pg_temp.collisions(by uuid) returns bigint language sql as $$
  select count(*) from public.audit_log
  where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001' and action = 'staff.pin_collision' and actor_user_id = by and ts > now() - interval '24 hours' $$;

select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xbb', '\xbc']::bytea[]), 'set:0', 'a free PIN is set');
select is(pg_temp.lookups(:LUIS), 'bb,bc', 'at every location of the person');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xbb', '\xbc']::bytea[]), 'set:0', 'setting the same PIN again collides with nobody');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]), 'pin_taken:0', 'a PIN a colleague uses is refused');
select is(pg_temp.lookups(:LUIS), 'bb,bc', 'and nothing changes, at no location');
select is((select count(*) from public.audit_log where tenant_id = :TA and action = 'staff.pin_collision'), 1::bigint, 'the collision is logged');
select is((select actor_user_id || ' ' || actor_kind || ' ' || entity_type || ' ' || entity_id || ' ' || (after -> 'location_ids')::text
           from public.audit_log where tenant_id = :TA and action = 'staff.pin_collision'),
          '11111111-1111-4111-8111-111111111111 user staff 57aff000-0000-7000-8000-000000000002 ["a1a1a1a1-0000-7000-8000-000000000001"]',
          'with who tried, for whom, and at which location');
select is((select string_agg(k, ',') from public.audit_log l, jsonb_object_keys(l.after) k
           where l.tenant_id = :TA and l.action = 'staff.pin_collision' and l.before is null), 'location_ids',
          'the log names neither the colleague nor the PIN: only the locations');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]) || pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[])
          || pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]) || pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]),
          'pin_taken:0pin_taken:0pin_taken:0pin_taken:0', 'five collisions in a day are answered');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xaa', '\xcc']::bytea[]), 'wait:86400',
          'the sixth try waits until the oldest of the five is a day old');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\xdd', '\xde']::bytea[]), 'wait:86400',
          'so does a free PIN: while it waits, the answer says nothing about which PINs are used');
select is(pg_temp.lookups(:LUIS), 'bb,bc', 'nothing was set while waiting');
select is((select count(*) from public.audit_log where tenant_id = :TA and action = 'staff.pin_collision'), 5::bigint, 'a refused try is not a collision');
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1, :A2]::uuid[], array['\xdd', '\xde']::bytea[]), 'set:0', 'another manager is not held back');
select is((select r.outcome || ':' || r.retry_after from app.set_pin_lookups(:TA, :LUIS, :U1, array[:A1, :A2]::uuid[], array['\xdd', '\xde']::bytea[], 4) r), 'wait:86400', 'a lower limit is a setting');
select is((select r.outcome || ':' || r.retry_after from app.set_pin_lookups(:TA, :LUIS, :U1, array[:A1, :A2]::uuid[], array['\xdd', '\xde']::bytea[], 5, '48 hours') r), 'wait:172800', 'and so is a longer window');
-- the limits can be made stricter, never looser: a value that would loosen or switch them off is refused
create function pg_temp.set_limits(m int, w interval, l int) returns text language plpgsql as $$
begin
  perform app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '22222222-2222-4222-8222-222222222222',
                              array['a1a1a1a1-0000-7000-8000-000000000001']::uuid[], array['\x77']::bytea[], m, w, l);
  return 'OK';
exception when others then return sqlstate;
end $$;
create function pg_temp.reactivate_limits(m int, w interval, l int) returns text language plpgsql as $$
begin
  perform app.reactivate_staff('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '22222222-2222-4222-8222-222222222222', m, w, l);
  return 'OK';
exception when others then return sqlstate;
end $$;
create temp table loose_limits (n int, m int, w interval, l int);
insert into loose_limits values
  (1, 6, '24 hours', 10), (2, 0, '24 hours', 10), (3, null, '24 hours', 10),
  (4, 5, '1 hour', 10), (5, 5, '0', 10), (6, 5, '-1 day', 10), (7, 5, null, 10), (8, 5, '31 days', 10),
  (9, 5, '24 hours', 11), (10, 5, '24 hours', 0), (11, 5, '24 hours', null);
select is((select string_agg(pg_temp.set_limits(m, w, l), ' ' order by n) from loose_limits),
          '22023 22023 22023 22023 22023 22023 22023 22023 22023 22023 22023',
          'setting a PIN refuses a limit above 5 or below 1, a window shorter than a day or longer than 30 days, a cap per location above 10 or below 1, and nulls');
select is((select string_agg(pg_temp.reactivate_limits(m, w, l), ' ' order by n) from loose_limits),
          '22023 22023 22023 22023 22023 22023 22023 22023 22023 22023 22023', 'so does re-activating');
select is(pg_temp.lookups(:LUIS), 'dd,de', 'and a refused call changes nothing');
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

-- removing a PIN: a null or empty lookup, never counted nor held back
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1, :A2]::uuid[], array['\xb1', '\xb2']::bytea[]), 'set:0', 'Luis gets a PIN');
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1]::uuid[], array[null]::bytea[]), 'set:0', 'a null lookup removes the PIN at that location');
select is(pg_temp.lookups(:LUIS), '-,b2', 'and only there');
select is(pg_temp.set_pin(:LUIS, :U2, array[:A2]::uuid[], array['\x']::bytea[]), 'set:0', 'so does an empty lookup');
select is(pg_temp.lookups(:LUIS), '-,-', 'the PIN is gone');
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1, :A2]::uuid[], array['\xb1', '\xb2']::bytea[]) || ' '
          || (select r.outcome from app.set_pin_lookups(:TA, :LUIS, :U2, array[:A1, :A2]::uuid[], null) r), 'set:0 set',
          'no lookups at all removes it at every location given');
select is(pg_temp.lookups(:LUIS), '-,-', 'at both');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array['\x01', null]::bytea[]), 'wait:86400', 'Laura still waits to set a PIN');
select is(pg_temp.set_pin(:LUIS, :U1, array[:A1, :A2]::uuid[], array[null, null]::bytea[]), 'set:0',
          'but removing one is not held back: it tells nothing about anyone''s PIN');
select is(pg_temp.collisions(:U2), 0::bigint, 'and removing is never a collision');

-- archive, set, re-activate: an archived person is no way around the count (Marta tries; Mía
-- uses a PIN at Polanco)
select is(pg_temp.set_pin(:MIA, :U2, array[:A2]::uuid[], array['\xd2']::bytea[]), 'set:0', 'Mía has a PIN at Polanco');
select is(pg_temp.attempt('service_role', $$update public.staff set is_active = false where id = '57aff000-0000-7000-8000-000000000002'$$), 'OK',
          'the backend archives Luis');
select is(pg_temp.set_pin(:LUIS, :U3, array[:A1, :A2]::uuid[], array['\xc1', '\xd2']::bytea[]), 'pin_taken:0',
          'a PIN an active colleague uses is refused also for an archived person');
select is(pg_temp.collisions(:U3), 1::bigint, 'counted and logged');
select is(pg_temp.set_pin(:LUIS, :U3, array[:A1, :A2]::uuid[], array['\xc1', '\xc2']::bytea[]), 'set:0', 'a free one is set');
select is(pg_temp.attempt('service_role', $$update public.staff set is_active = true where id = '57aff000-0000-7000-8000-000000000002'$$),
          'ERR 42501 a person with a PIN is re-activated through app.reactivate_staff',
          'the backend cannot re-activate a person with a PIN directly, even when nothing collides');
select is(pg_temp.set_pin(:MIA, :U2, array[:A2]::uuid[], array['\xc2']::bytea[]), 'set:0', 'meanwhile Mía takes Luis''s PIN at Polanco');
select is(pg_temp.attempt('service_role', $$update public.staff set is_active = true where id = '57aff000-0000-7000-8000-000000000002'$$),
          'ERR 42501 a person with a PIN is re-activated through app.reactivate_staff',
          'when it collides the direct refusal is the same, so it tells nothing');
select is(pg_temp.reactivate(:LUIS, :U3), 'pin_taken:0', 're-activating through the function answers that a colleague took the PIN');
select is((select is_active from public.staff where id = :LUIS), false, 'Luis stays archived');
select is((select (after -> 'location_ids')::text from public.audit_log where action = 'staff.pin_collision' and actor_user_id = :U3 order by id desc limit 1),
          '["a2a2a2a2-0000-7000-8000-000000000002"]', 'logged with the location only');
select is(pg_temp.collisions(:U3), 2::bigint, 'and counted with Marta''s PIN collisions');
select is(pg_temp.reactivate(:LUIS, :U3) || pg_temp.set_pin(:LUIS, :U3, array[:A1, :A2]::uuid[], array['\xc1', '\xc2']::bytea[]) || pg_temp.reactivate(:LUIS, :U3),
          'pin_taken:0pin_taken:0pin_taken:0', 'setting and re-activating share one count');
select is(pg_temp.reactivate(:LUIS, :U3) || ' ' || pg_temp.set_pin(:LUIS, :U3, array[:A1, :A2]::uuid[], array['\xc1', '\xc9']::bytea[]),
          'wait:86400 wait:86400', 'after five collisions both wait: no PIN is revealed past the limit');
select is(pg_temp.collisions(:U3), 5::bigint, 'each of the five was logged');
select is(pg_temp.set_pin(:LUIS, :U2, array[:A2]::uuid[], array['\xc3']::bytea[]) || ' ' || pg_temp.reactivate(:LUIS, :U2), 'set:0 reactivated:0',
          'with a new PIN Luis comes back');
select is((select bool_and(staff_is_active) from public.staff_location where staff_id = :LUIS), true, 'at every location');
select is(pg_temp.reactivate(:LUIS, :U2), 'reactivated:0', 're-activating an active person changes nothing');
-- a person with no PIN comes back directly
select is(pg_temp.attempt('service_role', $$update public.staff set is_active = false where id = '57aff000-0000-7000-8000-000000000004'$$)
          || pg_temp.attempt('service_role', $$update public.staff set is_active = true where id = '57aff000-0000-7000-8000-000000000004'$$), 'OKOK',
          'a person with no PIN is archived and re-activated directly');
update public.staff set is_active = false where id = :EVA;
select throws_ok($$select app.reactivate_staff('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000004', '44444444-4444-4444-8444-444444444444')$$,
  '42501', null, 'a manager of Centro only cannot re-activate a person with no PIN who works at Polanco');
select is((select is_active from public.staff where id = :EVA), false, 'Eva stays archived');
-- a person linked to no location is in the scope of a manager of every location only
insert into public.staff (id, tenant_id, display_name, pos_role, is_active) values (:NOE, :TA, 'Noé', 'waiter', false);
select throws_ok($$select app.reactivate_staff('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000005', '44444444-4444-4444-8444-444444444444')$$,
  '42501', null, 'nor a person linked to no location');
select is(pg_temp.reactivate(:NOE, :U3), 'reactivated:0', 'whom a manager of every location re-activates');
select is(pg_temp.reactivate(:EVA, :U3), 'reactivated:0', 'and through the function, even by a manager who waits');

-- who may set PINs
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000003', '55555555-5555-4555-8555-555555555555', array['a2a2a2a2-0000-7000-8000-000000000002']::uuid[], array['\x01']::bytea[])$$,
  '42501', null, 'a waiter cannot set PINs');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000003', '66666666-6666-4666-8666-666666666666', array['a2a2a2a2-0000-7000-8000-000000000002']::uuid[], array['\x01']::bytea[])$$,
  '42501', null, 'nor the owner of another restaurant');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000003', '99999999-9999-4999-8999-999999999999', array['a2a2a2a2-0000-7000-8000-000000000002']::uuid[], array['\x01']::bytea[])$$,
  '42501', null, 'nor someone who is no member');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '44444444-4444-4444-8444-444444444444', array['a1a1a1a1-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002']::uuid[], array['\x01', '\x02']::bytea[])$$,
  '42501', null, 'a manager of Centro only cannot set a PIN at Polanco');
select is(pg_temp.set_pin(:LUIS, :U4, array[:A1]::uuid[], array['\xc4']::bytea[]), 'set:0', 'but can at Centro');
select throws_ok($$select app.reactivate_staff('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '55555555-5555-4555-8555-555555555555')$$,
  '42501', null, 'a waiter cannot re-activate anyone');
update public.staff set is_active = false where id = :LUIS;
select throws_ok($$select app.reactivate_staff('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '44444444-4444-4444-8444-444444444444')$$,
  '42501', null, 'nor the manager of Centro a person with a PIN at Polanco');
select throws_ok($$select app.reactivate_staff('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-0000000000b1', '22222222-2222-4222-8222-222222222222')$$,
  'P0002', null, 'only a person of the restaurant named is re-activated');
update public.staff set is_active = true where id = :LUIS;

-- what the function refuses outright
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '11111111-1111-4111-8111-111111111111', array['a1a1a1a1-0000-7000-8000-000000000001']::uuid[], array['\x01', '\x02']::bytea[])$$,
  '22023', null, 'one lookup per location');
select throws_ok($$select app.set_pin_lookups('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '11111111-1111-4111-8111-111111111111', array[]::uuid[], array[]::bytea[])$$,
  '22023', null, 'at least one');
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
select is(pg_temp.attempt('service_role', $$select app.reactivate_staff('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', '22222222-2222-4222-8222-222222222222')$$),
          'OK', 'it re-activates through the other function');
select is((select bool_and(staff_is_active) from public.staff_location where staff_id = :LUIS), true, 'which marks the links again');
select is(pg_temp.attempt('service_role', $$insert into public.staff_location (tenant_id, staff_id, location_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002')$$),
          'OK', 'the backend still links a person to a location');
select is(pg_temp.attempt('service_role', $$insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000003', 'a1a1a1a1-0000-7000-8000-000000000001', '\xaa')$$),
          'ERR 42501 permission denied for table staff_location', 'but never with a lookup: an insert cannot test a PIN uncounted');
select is(pg_temp.attempt('service_role', $$insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000003', 'a1a1a1a1-0000-7000-8000-000000000001', null)$$),
          'ERR 42501 permission denied for table staff_location', 'not even naming the column with no lookup');
select is(pg_temp.attempt('service_role', $$delete from public.staff_location where staff_id = '57aff000-0000-7000-8000-000000000001' and location_id = 'a2a2a2a2-0000-7000-8000-000000000002'$$),
          'OK', 'the backend unlinks a person from a location');
select is(pg_temp.attempt('service_role', $$insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002', '\x5b')$$),
          'ERR 42501 permission denied for table staff_location', 'and a link inserted again cannot carry a lookup either');
select is(pg_temp.attempt('service_role', $$insert into public.staff_location (tenant_id, staff_id, location_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002')$$)
          || ' ' || pg_temp.lookups(:ANA), 'OK aa,-', 'it comes back with no PIN, to be set through the function');
select is(pg_temp.attempt('service_role', $$update public.staff_location set location_id = location_id, updated_at = now() where staff_id = '57aff000-0000-7000-8000-000000000001'$$),
          'OK', 'and updates the other columns of a link');
-- a link with a PIN cannot be moved to another person or location (Ana's link at Centro carries her PIN)
select is(pg_temp.attempt('service_role', $$update public.staff_location set staff_id = '57aff000-0000-7000-8000-000000000003' where staff_id = '57aff000-0000-7000-8000-000000000001' and location_id = 'a1a1a1a1-0000-7000-8000-000000000001'$$),
          'ERR 42501 staff_location.staff_id cannot change once written', 'a link is not handed to another person');
select is(pg_temp.attempt('service_role', $$update public.staff_location set location_id = 'a1a1a1a1-0000-7000-8000-000000000001' where staff_id = '57aff000-0000-7000-8000-000000000003' and location_id = 'a2a2a2a2-0000-7000-8000-000000000002'$$),
          'ERR 42501 staff_location.location_id cannot change once written', 'nor moved to another location');
select throws_ok($$update public.staff_location set location_id = 'a1a1a1a1-0000-7000-8000-000000000001' where staff_id = '57aff000-0000-7000-8000-000000000003'$$,
          '42501', 'staff_location.location_id cannot change once written', 'not by the tables'' owner either');
select is(pg_temp.lookups(:ANA) || ' ' || pg_temp.lookups(:MIA), 'aa,- c2', 'both links are as they were');
select ok(has_function_privilege('service_role', 'app.set_pin_lookups(uuid, uuid, uuid, uuid[], bytea[], int, interval, int)', 'execute')
          and has_function_privilege('service_role', 'app.reactivate_staff(uuid, uuid, uuid, int, interval, int)', 'execute'), 'the backend runs both');
select ok(not has_function_privilege('authenticated', 'app.set_pin_lookups(uuid, uuid, uuid, uuid[], bytea[], int, interval, int)', 'execute')
          and not has_function_privilege('anon', 'app.set_pin_lookups(uuid, uuid, uuid, uuid[], bytea[], int, interval, int)', 'execute')
          and not has_function_privilege('authenticated', 'app.reactivate_staff(uuid, uuid, uuid, int, interval, int)', 'execute')
          and not has_function_privilege('anon', 'app.reactivate_staff(uuid, uuid, uuid, int, interval, int)', 'execute'), 'a session does not');
select ok(not has_function_privilege('service_role', 'app.pin_collision_wait(uuid, uuid, uuid[], int, interval, int)', 'execute')
          and not has_function_privilege('service_role', 'app.log_pin_collision(uuid, uuid, uuid, uuid[])', 'execute')
          and not has_function_privilege('service_role', 'app.pin_lookups_taken(uuid, uuid, uuid[], bytea[])', 'execute'),
          'nor the parts the two share, so the backend cannot test or log around them');

-- a cap per location: managers taking turns cannot pass it (Laura's five collisions at Centro,
-- then Raúl's five)
select is(pg_temp.set_pin(:LUIS, :U4, array[:A1]::uuid[], array['\xaa']::bytea[]) || pg_temp.set_pin(:LUIS, :U4, array[:A1]::uuid[], array['\xaa']::bytea[])
          || pg_temp.set_pin(:LUIS, :U4, array[:A1]::uuid[], array['\xaa']::bytea[]) || pg_temp.set_pin(:LUIS, :U4, array[:A1]::uuid[], array['\xaa']::bytea[])
          || pg_temp.set_pin(:LUIS, :U4, array[:A1]::uuid[], array['\xaa']::bytea[]),
          'pin_taken:0pin_taken:0pin_taken:0pin_taken:0pin_taken:0', 'Raúl''s five collisions at Centro are answered');
select is((select count(*) from public.audit_log where action = 'staff.pin_collision' and tenant_id = :TA
           and ts > now() - interval '24 hours' and after -> 'location_ids' ? 'a1a1a1a1-0000-7000-8000-000000000001'), 10::bigint,
          'ten collisions at Centro today');
-- Pablo manages every location of A and has no collision of his own
insert into public.app_user (id, name) values (:U7, 'Pablo');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :U7, 'manager', null, true);
select is(pg_temp.set_pin(:LUIS, :U7, array[:A1, :A2]::uuid[], array['\x61', '\x62']::bytea[]), 'wait:86400',
          'so every manager waits to set a PIN there, also one with no collision of their own');
select is(pg_temp.set_pin(:LUIS, :U7, array[:A2]::uuid[], array['\x62']::bytea[]), 'set:0', 'at Polanco they still may');
update public.staff set is_active = false where id = :MIA;
select is(pg_temp.reactivate(:MIA, :U7), 'reactivated:0', 'and re-activate Mía, whose PIN is at Polanco only');
select is((select r.outcome || ':' || r.retry_after from app.set_pin_lookups(:TA, :LUIS, :U7, array[:A2]::uuid[], array['\x63']::bytea[], 5, '24 hours', 1) r),
          'wait:86400', 'a lower cap per location is a setting');

-- the owner is never locked out by the managers: the cap per location does not hold Jorge back,
-- his own limit does, and his collisions are counted and logged like anyone's
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1, :A2]::uuid[], array['\x61', '\x62']::bytea[]), 'set:0',
          'the owner sets a PIN at Centro while every manager waits there');
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1]::uuid[], array['\xaa']::bytea[]) || pg_temp.set_pin(:LUIS, :U2, array[:A1]::uuid[], array['\xaa']::bytea[])
          || pg_temp.set_pin(:LUIS, :U2, array[:A1]::uuid[], array['\xaa']::bytea[]) || pg_temp.set_pin(:LUIS, :U2, array[:A1]::uuid[], array['\xaa']::bytea[])
          || pg_temp.set_pin(:LUIS, :U2, array[:A1]::uuid[], array['\xaa']::bytea[]),
          'pin_taken:0pin_taken:0pin_taken:0pin_taken:0pin_taken:0', 'his collisions are answered');
select is(pg_temp.collisions(:U2), 5::bigint, 'and logged');
select is((select count(*) from public.audit_log where action = 'staff.pin_collision' and tenant_id = :TA
           and ts > now() - interval '24 hours' and after -> 'location_ids' ? 'a1a1a1a1-0000-7000-8000-000000000001'), 15::bigint,
          'and counted at Centro, where the managers keep waiting');
update public.staff set is_active = false where id = :MIA;
select is(pg_temp.set_pin(:LUIS, :U2, array[:A1]::uuid[], array['\x64']::bytea[]) || ' ' || pg_temp.reactivate(:MIA, :U2), 'wait:86400 wait:86400',
          'after five he waits like a manager would');
select is(pg_temp.lookups(:LUIS), '61,62', 'nothing was set while he waited');

-- part 4: no TRUNCATE or TRIGGER for the backend, which would skip the row grants above
select is((select string_agg(t || ':' || p, ' ' order by t, p)
           from unnest(array['staff', 'staff_location', 'pos_device', 'device_pairing_code', 'device_pairing_failure']) t,
                unnest(array['truncate', 'trigger']) p
           where has_table_privilege('service_role', ('public.' || t)::regclass, p)), null,
          'service_role has neither TRUNCATE nor TRIGGER on staff, staff_location, pos_device and the pairing tables');
select is(pg_temp.attempt('service_role', 'truncate public.staff_location'),
          'ERR 42501 permission denied for table staff_location', 'the backend cannot wipe every link and PIN at once');
select is(pg_temp.attempt('service_role', 'truncate public.pos_device'),
          'ERR 42501 permission denied for table pos_device', 'nor free every device id');
select is(pg_temp.attempt('service_role', $$create trigger zz after insert on public.staff_location for each row execute function app.staff_push_active()$$),
          'ERR 42501 permission denied for table staff_location', 'nor add a trigger that would run inside the definer functions');
select is(pg_temp.attempt('service_role', 'truncate public.staff'),
          'ERR 42501 permission denied for table staff', 'nor wipe every person');
select is(pg_temp.attempt('service_role', $$create trigger zz after update on public.staff for each row execute function app.staff_push_active()$$),
          'ERR 42501 permission denied for table staff', 'nor add a trigger on staff that would run inside app.reactivate_staff');
select is(pg_temp.lookups(:ANA), 'aa,-', 'the links are all still there');

select * from finish();
rollback;
