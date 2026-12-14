-- #750 (proposed): a price floor per open-price dish (supabase/migrations/20261216100000_menu_item_min_price.sql).
-- `menu_item.min_price` is whole centavos from 1; app.update_menu_item and app.create_menu_item set it
-- (a JSON number, a null clears it); the same value again changes nothing; a waiter never sets it;
-- app.pos_push_menu_prices gives it. Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000750'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000750'''
\set OWN '''11111111-1111-4111-8111-111111110750'''
\set WAIT '''33333333-3333-4333-8333-333333330750'''
\set CAT '''c0000000-0000-7000-8000-000000000750'''
\set FISH '''17000000-0000-7000-8000-000000000750'''

insert into public.tenant (id, name) values (:TA, 'Taquería del piso');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:WAIT, 'Mesero');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :WAIT, 'waiter', null, true);
insert into public.menu_category (tenant_id, id, location_id, name) values (:TA, :CAT, null, 'Platos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind, open_price) values
  (:TA, :FISH, null, 'Pescado del día', :CAT, 'dish', true);

create function pg_temp.as_caller(who uuid, app_role text, sess text, sql text)
returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000000750',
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

-- The column: whole centavos from 1, null for none --------------------------------------------------------
select is((select min_price from public.menu_item where id = :FISH), null, 'a dish has no floor until one is set');
select throws_ok($$update public.menu_item set min_price = 0 where id = '17000000-0000-7000-8000-000000000750'$$,
  '23514', null, 'a floor of 0 is refused by the table');
select throws_ok($$update public.menu_item set min_price = -5 where id = '17000000-0000-7000-8000-000000000750'$$,
  '23514', null, 'a negative one too');
select lives_ok($$update public.menu_item set min_price = 1 where id = '17000000-0000-7000-8000-000000000750'$$,
  '1 centavo itself is fine');
update public.menu_item set min_price = null where id = :FISH;

-- Setting it ----------------------------------------------------------------------------------------------
\set SET_MIN '$$select outcome from app.update_menu_item(''17000000-0000-7000-8000-000000000750'', ''{"min_price": 15000}'', null, null, ''req-750'')$$'
select is(pg_temp.as_caller(:WAIT, 'waiter', 'account', :SET_MIN), 'ERR 42501', 'a waiter is refused');
select is(pg_temp.as_caller(:OWN, 'owner', 'account', :SET_MIN), 'changed', 'the owner sets 15000');
select is((select min_price from public.menu_item where id = :FISH), 15000::bigint, 'it is stored');
select is(pg_temp.as_caller(:OWN, 'owner', 'account', :SET_MIN), 'same', 'the same floor again changes nothing');
select is((select count(*) from public.audit_log where tenant_id = :TA and action = 'menu_item.updated'),
          1::bigint, 'and writes no second audit row');
select is((select after -> 'min_price' from public.audit_log
           where tenant_id = :TA and action = 'menu_item.updated' and entity_id = :FISH),
          '15000'::jsonb, 'the audit row holds the floor after');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000750', '{"min_price": 150.5}', null, null, 'r2')$$),
  'ERR 22023', 'a floor with decimals is refused');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000750', '{"min_price": "150"}', null, null, 'r3')$$),
  'ERR 22023', 'a floor as text too');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000750', '{"min_price": null}', null, null, 'r4')$$),
  'changed', 'a null clears it');
select is((select min_price from public.menu_item where id = :FISH), null, 'cleared');

-- Creating one with it ------------------------------------------------------------------------------------
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select (app.create_menu_item(jsonb_build_object('name', 'Robalo', 'category_id', 'c0000000-0000-7000-8000-000000000750',
    'price', 0, 'open_price', true, 'min_price', 9000), null, 'r5') is not null)::text$$), 'true', 'a new dish is created with a floor');
select is((select min_price from public.menu_item where tenant_id = :TA and name = 'Robalo'), 9000::bigint, 'and keeps it');

select * from finish();
rollback;
