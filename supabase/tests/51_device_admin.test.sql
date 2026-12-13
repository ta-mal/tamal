-- TM-159: un-pairing a device (contract 03 section 5.8). Layer: integrity and access.
-- app.revoke_device: an account with devices.manage (its membership, not only its claims), a device
-- of its tenant at a location in its scope, never a PIN session. It sets revoked_at once (a second
-- call changes nothing and says so), ends the PIN session tokens given through the device, and
-- leaves the device's row, its folio prefix and its documents. app.pos_push_begin then refuses the
-- device (28000); it also refuses a token the device no longer has (P0002), so a push that found
-- the device by an old token cannot land after an un-pairing and a new pairing of the same id.
-- Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-0000000000aa'''
\set TB '''bbbbbbbb-0000-7000-8000-0000000000ba'''
\set A1 '''a1a1a1a1-0000-7000-8000-0000000000aa'''
\set A2 '''a2a2a2a2-0000-7000-8000-0000000000aa'''
\set B1 '''b1b1b1b1-0000-7000-8000-0000000000ba'''
\set OWN '''11111111-1111-4111-8111-1111111111aa'''
\set MGR '''22222222-2222-4222-8222-2222222222aa'''
\set CASH '''33333333-3333-4333-8333-3333333333aa'''
\set BOWN '''44444444-4444-4444-8444-4444444444ba'''
\set D1 '''de71ce00-0000-7000-8000-0000000001d1'''
\set D2 '''de71ce00-0000-7000-8000-0000000001d2'''
\set DB '''de71ce00-0000-7000-8000-0000000001db'''
\set ST '''57af0000-0000-7000-8000-0000000001aa'''
\set PS '''95e55000-0000-7000-8000-0000000001aa'''

insert into public.tenant (id, name) values (:TA, 'Taquería admin'), (:TB, 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City'),
  (:TB, :B1, 'Lejos', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:MGR, 'Gerente'), (:CASH, 'Cajero'), (:BOWN, 'Otro dueño');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :MGR, 'manager', array[:A1]::uuid[], false),
  (:TA, :CASH, 'cashier', null, true), (:TB, :BOWN, 'owner', null, true);
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  (:D1, :TA, :A1, 'Caja 1', 'android', '1.0.0', 'A', encode(sha256('t-d1'::bytea), 'hex'), :OWN),
  (:D2, :TA, :A2, 'Barra', 'ios', '1.0.0', 'A', encode(sha256('t-d2'::bytea), 'hex'), :OWN),
  (:DB, :TB, :B1, 'Lejana', 'web', '1.0.0', 'A', encode(sha256('t-db'::bytea), 'hex'), :BOWN);
insert into public.staff (id, tenant_id, display_name) values (:ST, :TA, 'Mesera');
insert into public.pos_pin_session (id, tenant_id, location_id, staff_id, device_id, started_at, proof)
  values (:PS, :TA, :A1, :ST, :D1, now(), repeat('A', 43) || '=');
insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  values (:TA, :A1, :PS, :D1, :ST, encode(sha256('pin-token'::bytea), 'hex'), now() + interval '10 minutes');

-- app.revoke_device as an account with these claims: 'REVOKED', 'ALREADY' or 'ERR <sqlstate>'
create function pg_temp.revoke(who uuid, tenant uuid, app_role text, locs jsonb, sess text, dev uuid)
returns text language plpgsql as $$
declare
  r record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', tenant, 'app_user_id', who,
    'app_role', app_role, 'session', sess, 'location_ids', locs)::text, true);
  set local role authenticated;
  begin
    select * into r from app.revoke_device(dev);
    reset role;
    return case when r.changed then 'REVOKED' else 'ALREADY' end;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

create function pg_temp.revoked(dev uuid) returns boolean language sql as $$
  select revoked_at is not null from public.pos_device where id = dev $$;

-- app.pos_push_begin as the backend, with the token `tok`: 'BEGUN' or 'ERR <sqlstate>'
create function pg_temp.push_begin(dev uuid, tok text) returns text language plpgsql as $$
begin
  set local role service_role;
  begin
    perform app.pos_push_begin(dev, encode(sha256(tok::bytea), 'hex'));
    reset role;
    return 'BEGUN';
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

-- Who may un-pair ---------------------------------------------------------------------------------
select is(pg_temp.revoke(:CASH, :TA, 'cashier', 'null', 'account', :D1), 'ERR 42501', 'a cashier cannot');
select is(pg_temp.revoke(:CASH, :TA, 'owner', 'null', 'account', :D1), 'ERR 42501',
          'the membership decides the role, not a claim that says owner');
select is(pg_temp.revoke(:OWN, :TA, 'owner', 'null', 'pin', :D1), 'ERR 42501', 'a PIN session never can');
select is(pg_temp.revoke(:BOWN, :TA, 'owner', 'null', 'account', :D1), 'ERR 42501',
          'an account is a member of the claimed tenant or it cannot');
select is(pg_temp.revoke(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :D2), 'ERR P0002',
          'a manager cannot reach a device outside their scope (404)');
select is(pg_temp.revoke(:MGR, :TA, 'manager', jsonb_build_array(:A1, :A2), 'account', :D2), 'ERR P0002',
          'the membership decides the scope, not claims that name more locations');
select is(pg_temp.revoke(:OWN, :TA, 'owner', 'null', 'account', :DB), 'ERR P0002', 'another tenant''s device is not found');
select is(pg_temp.revoke(:OWN, :TA, 'owner', 'null', 'account', 'de71ce00-0000-7000-8000-00000000ffff'), 'ERR P0002',
          'nor is an unknown one');
select ok(not pg_temp.revoked(:D1) and not pg_temp.revoked(:D2) and not pg_temp.revoked(:DB), 'none of them was un-paired');
select is(pg_temp.push_begin(:D1, 't-d1'), 'BEGUN', 'a paired device pushes');
select is(pg_temp.push_begin(:D1, 't-old'), 'ERR P0002',
          'a token the device no longer has pushes nothing, though it names the right device');

-- Un-pairing ----------------------------------------------------------------------------------------
select is(pg_temp.revoke(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :D1), 'REVOKED',
          'a manager un-pairs a device of their location');
select ok(pg_temp.revoked(:D1), 'its revoked_at is set');
select is((select array[name, folio_prefix, location_id::text] from public.pos_device where id = :D1),
          array['Caja 1', 'A', :A1], 'the row stays, with its name, its folio prefix and its location');
select is((select count(*) from public.pos_session_token where device_id = :D1), 0::bigint,
          'the PIN session tokens given through it are gone');
select is((select count(*) from public.pos_pin_session where device_id = :D1), 1::bigint,
          'its PIN sessions (documents it pushed) stay');
select is(pg_temp.push_begin(:D1, 't-d1'), 'ERR 28000', 'a push of the un-paired device is refused');
select is(pg_temp.revoke(:OWN, :TA, 'owner', 'null', 'account', :D1), 'ALREADY', 'un-pairing it again changes nothing');
select is(pg_temp.revoke(:OWN, :TA, 'owner', 'null', 'account', :D2), 'REVOKED', 'an owner un-pairs at any location');
select is(pg_temp.push_begin(:DB, 't-db'), 'BEGUN', 'another tenant''s device is untouched');

-- Who may run what -----------------------------------------------------------------------------------
select ok(has_function_privilege('authenticated', 'app.revoke_device(uuid)', 'execute')
          and not has_function_privilege('anon', 'app.revoke_device(uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.revoke_device(uuid)', 'execute'),
          'only an account un-pairs, through its own function');
select hasnt_function('app', 'pos_push_begin', array['uuid'], 'no push begins by the device id alone');
select ok(has_function_privilege('service_role', 'app.pos_push_begin(uuid, text)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_push_begin(uuid, text)', 'execute')
          and not has_function_privilege('anon', 'app.pos_push_begin(uuid, text)', 'execute'),
          'only the backend begins a push');
select ok(not has_column_privilege('authenticated', 'public.pos_device', 'revoked_at', 'update'),
          'an account cannot set revoked_at by itself');

select * from finish();
rollback;
