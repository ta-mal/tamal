-- TM-513: renaming a device (contract 03 section 5.8 "Renaming"). Layer: integrity and access.
-- app.rename_device: an account with devices.manage (its membership, not only its claims), a device
-- of its tenant at a location in its scope, never a PIN session. It sets name and nothing else, on
-- an un-paired device too, and answers the row with the name it had. A blank or over-long name is
-- 22023. Rows are written as postgres unless a test runs as a role.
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

insert into public.tenant (id, name) values (:TA, 'Taquería renombre'), (:TB, 'Otra');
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

-- app.rename_device as an account with these claims: 'RENAMED <old name>' or 'ERR <sqlstate>'
create function pg_temp.rename(who uuid, tenant uuid, app_role text, locs jsonb, sess text, dev uuid, nm text)
returns text language plpgsql as $$
declare
  r record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', tenant, 'app_user_id', who,
    'app_role', app_role, 'session', sess, 'location_ids', locs)::text, true);
  set local role authenticated;
  begin
    select * into r from app.rename_device(dev, nm);
    reset role;
    return 'RENAMED ' || r.old_name || ' > ' || r.name;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

create function pg_temp.name_of(dev uuid) returns text language sql as $$
  select name from public.pos_device where id = dev $$;

-- Who may rename -------------------------------------------------------------------------------------
select is(pg_temp.rename(:CASH, :TA, 'cashier', 'null', 'account', :D1, 'Nueva'), 'ERR 42501', 'a cashier cannot');
select is(pg_temp.rename(:CASH, :TA, 'owner', 'null', 'account', :D1, 'Nueva'), 'ERR 42501',
          'the membership decides the role, not a claim that says owner');
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'pin', :D1, 'Nueva'), 'ERR 42501', 'a PIN session never can');
select is(pg_temp.rename(:BOWN, :TA, 'owner', 'null', 'account', :D1, 'Nueva'), 'ERR 42501',
          'an account is a member of the claimed tenant or it cannot');
select is(pg_temp.rename(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :D2, 'Nueva'), 'ERR P0002',
          'a manager cannot reach a device outside their scope (404)');
select is(pg_temp.rename(:MGR, :TA, 'manager', jsonb_build_array(:A1, :A2), 'account', :D2, 'Nueva'), 'ERR P0002',
          'the membership decides the scope, not claims that name more locations');
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', :DB, 'Nueva'), 'ERR P0002', 'another tenant''s device is not found');
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', 'de71ce00-0000-7000-8000-00000000ffff', 'Nueva'), 'ERR P0002',
          'nor is an unknown one');
select is(array[pg_temp.name_of(:D1), pg_temp.name_of(:D2), pg_temp.name_of(:DB)], array['Caja 1', 'Barra', 'Lejana'],
          'none of them was renamed');

-- The name --------------------------------------------------------------------------------------------
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', :D1, ''), 'ERR 22023', 'an empty name is refused');
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', :D1, E' \t\n '), 'ERR 22023', 'a blank name is refused');
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', :D1, null), 'ERR 22023', 'no name is refused');
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', :D1, repeat('x', 121)), 'ERR 22023', '121 characters are refused');
select is(pg_temp.name_of(:D1), 'Caja 1', 'a refused name changes nothing');

-- Renaming ---------------------------------------------------------------------------------------------
select is(pg_temp.rename(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :D1, 'Terraza'), 'RENAMED Caja 1 > Terraza',
          'a manager renames a device of their location');
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', :D2, repeat('ñ', 120)), 'RENAMED Barra > ' || repeat('ñ', 120),
          'an owner renames at any location, 120 characters allowed');
select is((select array[folio_prefix, location_id::text, platform::text, revoked_at::text, token_hash]
           from public.pos_device where id = :D1),
          array['A', :A1, 'android', null, encode(sha256('t-d1'::bytea), 'hex')],
          'only the name changed: folio prefix, location, platform and token stay');
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', :D1, 'Terraza'), 'RENAMED Terraza > Terraza',
          'the same name is a rename that changes nothing');
update public.pos_device set revoked_at = now() where id = :D1;
select is(pg_temp.rename(:OWN, :TA, 'owner', 'null', 'account', :D1, 'Retirada'), 'RENAMED Terraza > Retirada',
          'an un-paired device can be renamed');
select ok((select revoked_at is not null from public.pos_device where id = :D1), 'and stays un-paired');

-- Who may run what -------------------------------------------------------------------------------------
select ok(has_function_privilege('authenticated', 'app.rename_device(uuid, text)', 'execute')
          and not has_function_privilege('anon', 'app.rename_device(uuid, text)', 'execute')
          and not has_function_privilege('service_role', 'app.rename_device(uuid, text)', 'execute'),
          'only an account renames, through its own function');
select ok(not has_column_privilege('authenticated', 'public.pos_device', 'name', 'update'),
          'an account cannot set a name by itself');

select * from finish();
rollback;
