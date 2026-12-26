-- #1544 (proposed): what a dish has and its allergens (supabase/migrations/20261225230000_menu_item_dish_info.sql).
-- `menu_item.description` is 1 to 240 characters, not blank; `menu_item.allergens` holds only the fixed set,
-- no nulls, empty by default. app.update_menu_item and app.create_menu_item set them, keeping the allergens
-- once each in the set's order; a null clears the description, `[]` the allergens, a null `allergens` is
-- refused; the same values again change nothing; a waiter never sets them.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001544'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000001544'''
\set OWN '''11111111-1111-4111-8111-111111111544'''
\set WAIT '''33333333-3333-4333-8333-333333331544'''
\set CAT '''c0000000-0000-7000-8000-000000001544'''
\set TACO '''17000000-0000-7000-8000-000000001544'''

insert into public.tenant (id, name) values (:TA, 'Taquería de la esquina');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:WAIT, 'Mesero');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :WAIT, 'waiter', null, true);
insert into public.menu_category (tenant_id, id, location_id, name) values (:TA, :CAT, null, 'Tacos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind) values
  (:TA, :TACO, null, 'Tacos al pastor', :CAT, 'dish');

create function pg_temp.as_caller(who uuid, app_role text, sql text)
returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000001544',
    'app_user_id', who, 'app_role', app_role, 'session', 'account', 'location_ids', null)::text, true);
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

-- The columns ---------------------------------------------------------------------------------------------
select is((select description from public.menu_item where id = :TACO), null, 'a dish says nothing until written');
select is((select allergens from public.menu_item where id = :TACO), '{}'::text[], 'and has no allergens marked');
select throws_ok($$update public.menu_item set allergens = '{cacahuate}' where id = '17000000-0000-7000-8000-000000001544'$$,
  '23514', null, 'an allergen outside the set is refused by the table');
select throws_ok($$update public.menu_item set allergens = '{peanut,NULL}' where id = '17000000-0000-7000-8000-000000001544'$$,
  '23514', null, 'a null in the list too');
select throws_ok($$update public.menu_item set description = '  ' where id = '17000000-0000-7000-8000-000000001544'$$,
  '23514', null, 'a blank description too');
select throws_ok($$update public.menu_item set description = repeat('x', 241) where id = '17000000-0000-7000-8000-000000001544'$$,
  '23514', null, 'and one over 240 characters');

-- Setting them --------------------------------------------------------------------------------------------
\set SET_INFO '$$select outcome from app.update_menu_item(''17000000-0000-7000-8000-000000001544'', ''{"description": "Con salsa macha", "allergens": ["sesame", "peanut", "sesame"]}'', null, null, ''req-1544'')$$'
select is(pg_temp.as_caller(:WAIT, 'waiter', :SET_INFO), 'ERR 42501', 'a waiter is refused');
select is(pg_temp.as_caller(:OWN, 'owner', :SET_INFO), 'changed', 'the owner writes both');
select is((select allergens from public.menu_item where id = :TACO), '{peanut,sesame}'::text[],
          'the allergens are kept once each, in the set''s order');
select is((select description from public.menu_item where id = :TACO), 'Con salsa macha', 'the description is stored');
select is(pg_temp.as_caller(:OWN, 'owner', :SET_INFO), 'same', 'the same values again change nothing');
select is((select count(*) from public.audit_log where tenant_id = :TA and action = 'menu_item.updated'),
          1::bigint, 'one audit row');
select is((select after -> 'allergens' from public.audit_log
           where tenant_id = :TA and action = 'menu_item.updated'),
          '["peanut", "sesame"]'::jsonb, 'which names the allergens as stored');
select is(pg_temp.as_caller(:OWN, 'owner',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000001544', '{"allergens": null}', null, null, null)$$),
  'ERR 22023', 'a null list is refused: [] clears it');
select is(pg_temp.as_caller(:OWN, 'owner',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000001544', '{"allergens": ["cacahuate"]}', null, null, null)$$),
  'ERR 22023', 'a Spanish label is not an allergen');
select is(pg_temp.as_caller(:OWN, 'owner',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000001544', '{"description": 5}', null, null, null)$$),
  'ERR 22023', 'a description is a string');
select is(pg_temp.as_caller(:OWN, 'owner',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000001544', '{"description": null, "allergens": []}', null, null, null)$$),
  'changed', 'a null and [] clear them');
select is((select (description, allergens)::text from public.menu_item where id = :TACO), '(,{})', 'both cleared');

-- A new dish ----------------------------------------------------------------------------------------------
select unalike(pg_temp.as_caller(:OWN, 'owner',
  $$select id::text from app.create_menu_item('{"name": "Mole", "category_id": "c0000000-0000-7000-8000-000000001544",
    "price": 12000, "description": "Pollo en mole", "allergens": ["sesame", "peanut"]}', null, null)$$),
  'ERR%', 'the owner creates a dish with both');
select is((select (description, allergens)::text from public.menu_item where tenant_id = :TA and name = 'Mole'),
  '("Pollo en mole","{peanut,sesame}")', 'a new dish takes its description and allergens, in order');
select unalike(pg_temp.as_caller(:OWN, 'owner',
  $$select id::text from app.create_menu_item('{"name": "Agua", "category_id": "c0000000-0000-7000-8000-000000001544",
    "price": 3000}', null, null)$$),
  'ERR%', 'and one without them');
select is((select (description, allergens)::text from public.menu_item where tenant_id = :TA and name = 'Agua'),
  '(,{})', 'has none');

select * from finish();
rollback;
