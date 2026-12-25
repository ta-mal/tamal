-- TM-1495 (migrations/20261225140000_recipe_business_day.sql). A tenant of this test's own; rolled back.
-- A recipe saved between midnight and the location's cutoff starts with the business day it was made in, the day the
-- inventory's writes (waste, receipts, the ingredient import) call today, not the new calendar day. app.now pins the
-- clock, so the test holds at any hour.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001495'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000001495'''
\set OWN '''11111111-1111-4111-8111-111111111495'''
\set LIME '''17000000-0000-7000-8000-000000001495'''
\set TACO '''27000000-0000-7000-8000-000000001495'''
\set TORTA '''37000000-0000-7000-8000-000000001495'''
\set SOPA '''47000000-0000-7000-8000-000000001495'''

insert into public.tenant (id, name) values (:TA, 'Taquería de la madrugada');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :LOC, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :OWN, 'owner', null, true);
insert into public.ingredient (id, tenant_id, name, base_unit) values (:LIME, :TA, 'Limón', 'g');
insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source)
values (:TA, :LIME, 0.1, '2020-01-01', 'manual');
insert into public.menu_item (id, tenant_id, name) values (:TACO, :TA, 'Taco'), (:TORTA, :TA, 'Torta'), (:SOPA, :TA, 'Sopa');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from)
values (:TA, :LOC, :TACO, 11600, '2020-01-01');
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', :TA,
  'app_user_id', :OWN, 'app_role', 'owner', 'session', 'account', 'location_ids', null, 'all_locations', true)::text, true);

-- The day the recipe saved for the dish starts (a statement of its own, so it sees the row the save wrote).
create function pg_temp.recipe(dish uuid, since date default null) returns date language plpgsql as $$
declare
  made uuid := app.upsert_recipe(jsonb_build_object('target_kind', 'menu_item', 'target_id', dish, 'yield_qty', '1',
    'effective_from', since, 'lines', jsonb_build_array(jsonb_build_object(
      'ingredient_id', '17000000-0000-7000-8000-000000001495', 'qty', '10', 'unit', 'g'))));
begin
  return (select r.effective_from from public.recipe r where r.id = made);
end
$$;

-- Mexico City is UTC-6 in December: 07:30Z is 01:30 local, before the 05:00 cutoff.
set local app.now = '2026-12-10 07:30:00+00';
select is(app.price_today(:TA), date '2026-12-09', 'at 01:30 the inventory''s today is still the business day before');
select is(pg_temp.recipe(:TACO), date '2026-12-09', 'a recipe saved at 01:30 starts on that business day, not the calendar day');
select is(app.recipe_of_record(:TACO, null, app.price_today(:TA)) is not null, true,
          'so a waste or a sale of that business day finds it');
select is((select s.cost from public.dish_cost_snapshot s where s.menu_item_id = :TACO and s.date = '2026-12-09'), 100::bigint,
          'and the dish is costed from that day: 10 g at 0.10 pesos');
select lives_ok($$select pg_temp.recipe('37000000-0000-7000-8000-000000001495', '2026-12-09')$$,
                'the business day may be named: it is not a day in the past');
select throws_ok($$select pg_temp.recipe('37000000-0000-7000-8000-000000001495', '2026-12-08')$$, '22023',
                 'effective_from cannot be before today',
                 'the day before it is');

-- 20:00Z is 14:00 local: the business day is the calendar day.
set local app.now = '2026-12-10 20:00:00+00';
select is(pg_temp.recipe(:SOPA), date '2026-12-10', 'in the afternoon a recipe starts on the calendar day');

select * from finish();
rollback;
