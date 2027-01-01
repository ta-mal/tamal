-- TM-2231 (migrations/20261230170000_recipe_seen_version.sql). A tenant of this test's own; rolled back.
-- app.upsert_recipe refuses (TM409) a recipe_version that is not the one in effect today; absent, it is not checked.
-- Two saves at once are in apps/api/tests/pos/test_recipes_route_db.py: they need two connections.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000002231'''
\set OWN '''11111111-1111-4111-8111-111111112231'''
\set LIME '''17000000-0000-7000-8000-000000002231'''
\set SALSA '''27000000-0000-7000-8000-000000002231'''
\set TACO '''37000000-0000-7000-8000-000000002231'''

insert into public.tenant (id, name) values (:TA, 'Taquería de dos pantallas');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :OWN, 'owner', null, true);
insert into public.ingredient (id, tenant_id, name, base_unit) values (:LIME, :TA, 'Limón', 'g'), (:SALSA, :TA, 'Salsa', 'ml');
insert into public.menu_item (id, tenant_id, name) values (:TACO, :TA, 'Taco');
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', :TA,
  'app_user_id', :OWN, 'app_role', 'owner', 'session', 'account', 'location_ids', null, 'all_locations', true)::text, true);

-- Saves `qty` grams of lime as the recipe of `target`; `seen` null: the field is not sent. Gives the version saved.
create function pg_temp.save(kind text, target uuid, qty int, seen int default null) returns int language plpgsql as $$
declare
  made uuid := app.upsert_recipe(jsonb_strip_nulls(jsonb_build_object('target_kind', kind, 'target_id', target,
    'yield_qty', '1', 'recipe_version', seen, 'lines', jsonb_build_array(jsonb_build_object(
      'ingredient_id', '17000000-0000-7000-8000-000000002231', 'qty', qty::text, 'unit', 'g')))));
begin
  return (select r.recipe_version from public.recipe r where r.id = made);
end
$$;

select is(pg_temp.save('menu_item', :TACO, 10, 0), 1, '0 with no recipe saves the first one');
select throws_ok(format('select pg_temp.save(%L, %L, 20, 0)', 'menu_item', :TACO), 'TM409', null,
                 '0 when there is one already is refused');
select is(pg_temp.save('menu_item', :TACO, 20, 1), 2, 'the version seen saves the next');
select throws_ok(format('select pg_temp.save(%L, %L, 30, 1)', 'menu_item', :TACO), 'TM409', null, 'a stale one is refused');
select is(pg_temp.save('menu_item', :TACO, 20, 1), 2, 'the same recipe again writes nothing, whatever it saw');
select is(pg_temp.save('menu_item', :TACO, 30), 3, 'absent is not checked');
select is(pg_temp.save('ingredient', :SALSA, 10, 0), 1, 'a preparation: its first recipe');
select is(pg_temp.save('ingredient', :SALSA, 20, 1), 2, 'and the next');
select throws_ok(format('select pg_temp.save(%L, %L, 30, 1)', 'ingredient', :SALSA), 'TM409', null,
                 'a stale one of a preparation is refused');

select * from finish();
rollback;
