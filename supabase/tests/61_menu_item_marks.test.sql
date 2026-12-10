-- #462. Layer: integrity and access (supabase/migrations/20261210230000_menu_item_marks.sql).
-- app.set_menu_item_marks: an account with catalog.write (its membership, not only its claims), never a
-- PIN session, changes the price-check mark of a menu item of its tenant in its scope; an item of
-- every location needs a scope over every location. A stale version changes nothing; the same value
-- changes nothing and says so; a change bumps the item's version. Rows are written as postgres unless
-- a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000462'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000462'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000462'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000462'''
\set B1 '''b1b1b1b1-0000-7000-8000-000000000462'''
\set OWN '''11111111-1111-4111-8111-111111110462'''
\set MGR '''22222222-2222-4222-8222-222222220462'''
\set WAIT '''33333333-3333-4333-8333-333333330462'''
\set BOWN '''44444444-4444-4444-8444-444444440462'''
\set MALL '''55555555-5555-4555-8555-555555550462'''
\set FISH '''17000000-0000-7000-8000-000000000462'''
\set CENTRO_ONLY '''17000000-0000-7000-8000-000000001462'''
\set POLANCO_ONLY '''17000000-0000-7000-8000-000000002462'''
\set MODIFIER '''17000000-0000-7000-8000-000000003462'''
\set THEIRS '''17000000-0000-7000-8000-000000004462'''

insert into public.tenant (id, name) values (:TA, 'Taquería marcas'), (:TB, 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City'),
  (:TB, :B1, 'Lejos', 'America/Mexico_City');
insert into public.app_user (id, name) values
  (:OWN, 'Dueña'), (:MGR, 'Gerente'), (:WAIT, 'Mesero'), (:BOWN, 'Otro dueño'), (:MALL, 'Gerente general');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :MGR, 'manager', array[:A1]::uuid[], false),
  (:TA, :WAIT, 'waiter', null, true), (:TB, :BOWN, 'owner', null, true),
  (:TA, :MALL, 'manager', array[:A1, :A2]::uuid[], false);
insert into public.menu_item (tenant_id, id, location_id, name, kind) values
  (:TA, :FISH, null, 'Pescado del día', 'dish'),
  (:TA, :CENTRO_ONLY, :A1, 'Especial Centro', 'dish'),
  (:TA, :POLANCO_ONLY, :A2, 'Especial Polanco', 'dish'),
  (:TA, :MODIFIER, null, 'Extra queso', 'modifier'),
  (:TB, :THEIRS, null, 'Ajeno', 'dish');

-- app.set_menu_item_marks as an account with these claims: the outcome and the version after the
-- call ('changed 2'), or 'ERR <sqlstate>'
create function pg_temp.mark(who uuid, tenant uuid, app_role text, locs jsonb, sess text, item uuid,
                             open boolean, ver int default null)
returns text language plpgsql as $$
declare
  r record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', tenant, 'app_user_id', who,
    'app_role', app_role, 'session', sess, 'location_ids', locs)::text, true);
  set local role authenticated;
  begin
    select * into r from app.set_menu_item_marks(item, open, ver);
    reset role;
    return r.outcome || ' ' || r.version;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

create function pg_temp.is_open(item uuid) returns boolean language sql as $$
  select open_price from public.menu_item where id = item $$;

-- Who may set it ----------------------------------------------------------------------------------
select is(pg_temp.mark(:WAIT, :TA, 'waiter', 'null', 'account', :FISH, true), 'ERR 42501', 'a waiter cannot');
select is(pg_temp.mark(:WAIT, :TA, 'owner', 'null', 'account', :FISH, true), 'ERR 42501',
          'the membership decides the role, not a claim that says owner');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'pin', :FISH, true), 'ERR 42501', 'a PIN session never can');
select is(pg_temp.mark(:BOWN, :TA, 'owner', 'null', 'account', :FISH, true), 'ERR 42501',
          'an account is a member of the claimed tenant or it cannot');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :THEIRS, true), 'ERR P0002',
          'another tenant''s item is not found');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :MODIFIER, true), 'ERR P0002',
          'nor is an imported modifier, which is not a menu item');
select is(pg_temp.mark(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :POLANCO_ONLY, true), 'ERR P0002',
          'a manager cannot reach an item of another location (404)');
select is(pg_temp.mark(:MGR, :TA, 'manager', jsonb_build_array(:A1, :A2), 'account', :POLANCO_ONLY, true), 'ERR P0002',
          'the membership decides the scope, not claims that name more locations');
select is(pg_temp.mark(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :FISH, true), 'ERR 42501',
          'a manager of one location cannot change an item every location sells');
select ok(not pg_temp.is_open(:FISH) and not pg_temp.is_open(:POLANCO_ONLY) and not pg_temp.is_open(:THEIRS),
          'none of them changed');

-- Setting it --------------------------------------------------------------------------------------
select is(pg_temp.mark(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :CENTRO_ONLY, true), 'changed 2',
          'a manager marks an item of their location, and its version goes up');
select ok(pg_temp.is_open(:CENTRO_ONLY), 'it is open price');
select is(pg_temp.mark(:MALL, :TA, 'manager', jsonb_build_array(:A1, :A2), 'account', :FISH, true), 'changed 2',
          'a manager of every location marks an item every location sells');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :FISH, true), 'same 2',
          'the same value again changes nothing');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :FISH, null), 'same 2', 'no value changes nothing');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :FISH, false, 1), 'stale 2',
          'an old version changes nothing (409)');
select ok(pg_temp.is_open(:FISH), 'it is still open price');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :FISH, false, 2), 'changed 3',
          'the current version takes it off');
select ok(not pg_temp.is_open(:FISH), 'it is no longer open price');

-- Who may run what -----------------------------------------------------------------------------------
select ok(has_function_privilege('authenticated', 'app.set_menu_item_marks(uuid, boolean, int)', 'execute')
          and not has_function_privilege('anon', 'app.set_menu_item_marks(uuid, boolean, int)', 'execute')
          and not has_function_privilege('service_role', 'app.set_menu_item_marks(uuid, boolean, int)', 'execute'),
          'only an account sets the marks, through its own function');
select ok(not has_column_privilege('authenticated', 'public.menu_item', 'open_price', 'update'),
          'an account cannot set the mark by itself');

select * from finish();
rollback;
