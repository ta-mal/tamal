-- #463. Layer: access and audit (supabase/migrations/20261211150000_menu_item_writes.sql).
-- app.update_menu_item, app.create_menu_item and app.archive_menu_item: an account session with
-- catalog.write (owner, admin, manager), never a PIN session or a waiter; each change writes exactly one
-- audit row itself, a refusal or a change of nothing none; a new price starts today and the old one
-- ends yesterday; the helpers are no one's to call. Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000463'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000463'''
\set OWN '''11111111-1111-4111-8111-111111110463'''
\set WAIT '''33333333-3333-4333-8333-333333330463'''
\set CAT '''c0000000-0000-7000-8000-000000000463'''
\set FISH '''17000000-0000-7000-8000-000000000463'''

insert into public.tenant (id, name) values (:TA, 'Taquería del menú');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:WAIT, 'Mesero');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :WAIT, 'waiter', null, true);
insert into public.menu_category (tenant_id, id, name) values (:TA, :CAT, 'Platos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind)
values (:TA, :FISH, null, 'Pescado del día', :CAT, 'dish');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from)
values (:TA, :A1, :FISH, 38000, '2026-01-01');

-- A call as an account of the tenant: its first column as text, or 'ERR <sqlstate>'
create function pg_temp.as_caller(who uuid, app_role text, sess text, sql text)
returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000000463',
    'app_user_id', who, 'app_role', app_role, 'session', sess, 'location_ids', null)::text, true);
  set local role authenticated;
  begin
    execute sql into r;
    reset role;
    return r;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

create function pg_temp.audits(act text) returns bigint language sql as $$
  select count(*) from public.audit_log
  where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000463' and action = act $$;

\set RENAME '$$select outcome from app.update_menu_item(''17000000-0000-7000-8000-000000000463'', ''{"name": "Pescado zarandeado", "price": 42000}'', null, null, ''req-463'')$$'

select is(pg_temp.as_caller(:WAIT, 'waiter', 'account', :RENAME), 'ERR 42501', 'a waiter is refused');
select is(pg_temp.as_caller(:OWN, 'owner', 'pin', :RENAME), 'ERR 42501', 'a PIN session never changes the menu, the owner''s neither');
select is(pg_temp.as_caller(:OWN, 'owner', 'pin',
  $$select id::text from app.create_menu_item('{"name": "Agua", "category_id": "c0000000-0000-7000-8000-000000000463", "price": 3000}', null)$$),
  'ERR 42501', 'nor creates an item');
select is(pg_temp.as_caller(:OWN, 'owner', 'pin',
  $$select changed::text from app.archive_menu_item('17000000-0000-7000-8000-000000000463')$$),
  'ERR 42501', 'nor archives one');
-- Another tenant's owner never finds this tenant's fish.
insert into public.tenant (id, name) values ('bbbbbbbb-0000-7000-8000-000000000463', 'Otra taquería');
insert into public.app_user (id, name) values ('22222222-2222-4222-8222-222222220463', 'Otro dueño');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  ('bbbbbbbb-0000-7000-8000-000000000463', '22222222-2222-4222-8222-222222220463', 'owner', null, true);
create function pg_temp.as_other_tenant(sql text) returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'bbbbbbbb-0000-7000-8000-000000000463',
    'app_user_id', '22222222-2222-4222-8222-222222220463', 'app_role', 'owner', 'session', 'account',
    'location_ids', null)::text, true);
  set local role authenticated;
  begin
    execute sql into r;
    reset role;
    return r;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;
select is(pg_temp.as_other_tenant(:RENAME), 'ERR P0002', 'another tenant''s owner does not find the fish');
select is(pg_temp.as_other_tenant(
  $$select changed::text from app.archive_menu_item('17000000-0000-7000-8000-000000000463')$$),
  'ERR P0002', 'nor archives it');
select is(pg_temp.as_other_tenant(
  $$select id::text from app.create_menu_item('{"name": "Agua", "category_id": "c0000000-0000-7000-8000-000000000463", "price": 3000}', null)$$),
  'ERR 22023', 'nor puts an item in this tenant''s category');
select is(pg_temp.audits('menu_item.updated'), 0::bigint, 'a refusal writes no audit row');

-- 12:00 local on 2026-12-10 (UTC-6): pinned, so the dates below are not read from the function that writes them
set local app.now = '2026-12-10 18:00:00+00';
select is(pg_temp.as_caller(:OWN, 'owner', 'account', :RENAME), 'changed', 'the owner renames and reprices the fish');
select results_eq(
  $$select actor_user_id, before, after, request_id from public.audit_log
    where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000463' and action = 'menu_item.updated'$$,
  $$values ('11111111-1111-4111-8111-111111110463'::uuid,
            '{"name": "Pescado del día", "at": {"a1a1a1a1-0000-7000-8000-000000000463": {"price": 38000}}}'::jsonb,
            '{"name": "Pescado zarandeado", "at": {"a1a1a1a1-0000-7000-8000-000000000463": {"price": 42000}}}'::jsonb,
            'req-463')$$,
  'one audit row, written by the function: who, only what changed, the request');
select results_eq(
  $$select price_gross, effective_from, effective_to
    from public.menu_item_price where menu_item_id = '17000000-0000-7000-8000-000000000463'
    order by effective_from$$,
  $$values (38000::bigint, date '2026-01-01', date '2026-12-09'), (42000::bigint, date '2026-12-10', null::date)$$,
  'the old price ends yesterday and the new one starts today: past sales keep theirs');
select is(pg_temp.as_caller(:OWN, 'owner', 'account', :RENAME), 'same', 'the same values again change nothing');
select is(pg_temp.audits('menu_item.updated'), 1::bigint, 'and write no row');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000463', '{"location_id": "x"}', null, null)$$),
  'ERR 22023', 'a field the function does not change is refused');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select changed::text from app.archive_menu_item('17000000-0000-7000-8000-000000000463', 'req-463b')$$),
  'true', 'the owner archives it');
select is(pg_temp.audits('menu_item.archived'), 1::bigint, 'one row for the archive');

select ok(not has_function_privilege('authenticated', 'app.menu_set_place(uuid, uuid, uuid, jsonb)', 'execute'),
          'an account never calls a helper that writes without the checks');
select ok(not has_function_privilege('authenticated', 'app.menu_writer()', 'execute'), 'nor the caller check');
select ok(not has_function_privilege('service_role', 'app.update_menu_item(uuid, jsonb, uuid, int, text)', 'execute'),
          'the backend role does not change the menu through the account''s function');

-- A category of one location refused for another location's item: supabase/tests/65_menu_min_weight.test.sql.
select * from finish();
rollback;
