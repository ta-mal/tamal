-- TM-1497 (migrations/20261225160000_one_business_day.sql). A tenant of this test's own; rolled back.
-- Every "today" is the location's business day: between local midnight and the cutoff it is still the day before.
-- app.now pins the instant (a fixed date), so the test holds at any real hour and on any real date.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001497'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000001497'''
\set OWN '''11111111-1111-4111-8111-111111111497'''
\set LIME '''17000000-0000-7000-8000-000000001497'''
\set TACO '''27000000-0000-7000-8000-000000001497'''
\set ALERT '''37000000-0000-7000-8000-000000001497'''

insert into public.tenant (id, name) values (:TA, 'Taquería de la madrugada');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :LOC, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations, can_approve)
values (:TA, :OWN, 'owner', null, true, '{recipe.upsert}');
insert into public.ingredient (id, tenant_id, name, base_unit) values (:LIME, :TA, 'Limón', 'g');
insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source)
values (:TA, :LIME, 0.1, '2020-01-01', 'manual');
insert into public.menu_item (id, tenant_id, name) values (:TACO, :TA, 'Taco');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from)
values (:TA, :LOC, :TACO, 11600, '2020-01-01');
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', :TA,
  'app_user_id', :OWN, 'app_role', 'owner', 'session', 'account', 'location_ids', null, 'all_locations', true)::text, true);

-- An instant on 2026-12-09, local time in Mexico City.
create function pg_temp.at(t time) returns text language sql immutable as $$
  select (('2026-12-09'::date + t) at time zone 'America/Mexico_City')::text
$$;
-- The AI's recipe change of the taco, filed as the importer files one and approved by the owner.
create function pg_temp.ai_recipe(qty text) returns jsonb language sql as $$
  with x as (
    insert into public.pending_change (tenant_id, kind, target_type, target_id, base_version, payload, diff,
                                       proposed_by_user, proposed_via, required_role, expires_at)
    values ('aaaaaaaa-0000-7000-8000-000000001497', 'recipe.upsert', 'menu_item', '27000000-0000-7000-8000-000000001497',
            app.pending_base_version('recipe.upsert', '27000000-0000-7000-8000-000000001497', '{}'),
            jsonb_build_object('kind', 'recipe.upsert', 'target_id', '27000000-0000-7000-8000-000000001497',
              'values', jsonb_build_object('yield_qty', '1.000000', 'lines', jsonb_build_array(jsonb_build_object(
                'ingredient_name', 'Limón', 'ingredient_external_id', null, 'qty_base', qty, 'unit', 'g',
                'yield_override_pct', null)))),
            jsonb_build_object('after', jsonb_build_object('yield_qty', '1.000000', 'lines', jsonb_build_array(
              jsonb_build_object('ingredient_name', 'Limón', 'ingredient_external_id', null,
                                 'ingredient_id', '17000000-0000-7000-8000-000000001497', 'sub_recipe_id', null,
                                 'new_ingredient', false, 'qty_base', qty, 'unit', 'g', 'yield_override_pct', null)))),
            '11111111-1111-4111-8111-111111111497', 'import', 'manager', now() + interval '1 day')
    returning id)
  select app.apply_pending_change(x.id, '11111111-1111-4111-8111-111111111497') from x
$$;
-- A direct save of the taco's recipe (POST /v1/recipes), from today.
create function pg_temp.save_recipe(qty text) returns uuid language sql as $$
  select app.upsert_recipe(jsonb_build_object('target_kind', 'menu_item', 'target_id', '27000000-0000-7000-8000-000000001497',
    'yield_qty', '1', 'lines', jsonb_build_array(jsonb_build_object(
      'ingredient_id', '17000000-0000-7000-8000-000000001497', 'qty', qty, 'unit', 'g'))))
$$;

-- 01:30, before the 05:00 cutoff: every today is the 8th ---------------------------------------
select set_config('app.now', pg_temp.at('01:30'), true);
select is(app.business_today(:LOC), '2026-12-08'::date, 'at 01:30 a location''s today is the business day before');
select is(app.tenant_today(:TA), '2026-12-08'::date, 'so is the tenant''s');
select is((select array[t.first_day, t.last_day] from app.tenant_days(:TA) t), array['2026-12-08', '2026-12-08']::date[],
          'and the earliest and latest location''s');
select is(app.business_today(:LOC), app.price_today(:TA), 'the same day the inventory''s writes name');

select is(pg_temp.ai_recipe('20.000000') ->> 'code', 'applied', 'the owner applies the AI''s recipe change at 01:30');
select is((select r.effective_from from public.recipe r where r.menu_item_id = :TACO and r.status = 'confirmed'
           order by r.recipe_version desc limit 1), '2026-12-08'::date,
          'it starts on the business day, as a direct save would');
select is(app.pending_base_version('recipe.upsert', :TACO, '{}'),
          (select max(r.recipe_version) from public.recipe r where r.menu_item_id = :TACO),
          'the next proposal carries that version, not "a later version starts tomorrow" (-1)');
select lives_ok('select pg_temp.save_recipe(''10'')', 'a direct save of the dish before the cutoff is not refused');
select is((select s.cost from public.dish_cost_snapshot s where s.menu_item_id = :TACO and s.location_id = :LOC
           and s.date = '2026-12-08'), 100::bigint, 'the business day is costed with it: 10 g at 0.10 pesos');
select is((select count(*) from public.dish_cost_snapshot s where s.menu_item_id = :TACO and s.date = '2026-12-09'), 0::bigint,
          'and no cost is written for the calendar day, which has not begun');

select is(app.fill_dish_costs_today(:TA) >= 0, true, 'the hourly costing run fills each location''s today');
select is((select count(*) from public.dish_cost_snapshot s where s.menu_item_id = :TACO and s.date = '2026-12-09'), 0::bigint,
          'which is the business day, not the calendar day');

select app.record_sync_day(:TA, :LOC);
select is(app.sync_dated_through(:TA, :LOC), '2026-12-08'::date, 'the POS sync day is the business day');

-- the location's own cutoff, and its edges ------------------------------------------------------
select set_config('app.now', pg_temp.at('04:59:59'), true);
select is(app.business_today(:LOC), '2026-12-08'::date, 'one second before the cutoff it is still the 8th');
select set_config('app.now', pg_temp.at('05:00'), true);
select is(app.business_today(:LOC), '2026-12-09'::date, 'at the cutoff the 9th begins');
update public.location set business_day_cutoff = '04:00' where id = :LOC;
select set_config('app.now', pg_temp.at('04:30'), true);
select is(app.business_today(:LOC), '2026-12-09'::date, 'each location''s own cutoff counts (04:00 here)');
update public.location set business_day_cutoff = '05:00' where id = :LOC;

-- 14:00: the business day is the calendar day ---------------------------------------------------
select set_config('app.now', pg_temp.at('14:00'), true);
select is(app.business_today(:LOC), '2026-12-09'::date, 'in the afternoon today is the calendar day');
select is(app.tenant_today(:TA), '2026-12-09'::date, 'for the tenant too');
select is(pg_temp.ai_recipe('30.000000') ->> 'code', 'applied', 'an AI change in the afternoon');
select is((select r.effective_from from public.recipe r where r.menu_item_id = :TACO and r.status = 'confirmed'
           order by r.recipe_version desc limit 1), '2026-12-09'::date, 'starts on the calendar day, as before');

-- a margin alert written at 02:00 on the 9th was judged on the 8th: the 9th can end it -----------
-- The taco is over its goal on the 10th (90 %) but reached it on the 9th (10 %).
update public.dish_cost_snapshot set cost = 1000, margin = 9000, food_cost_pct = 10, price_net = 10000
where menu_item_id = :TACO and location_id = :LOC and date = '2026-12-09';
insert into public.dish_cost_snapshot (tenant_id, menu_item_id, location_id, date, cost, price_net, margin, food_cost_pct, confidence)
values (:TA, :TACO, :LOC, '2026-12-10', 9000, 10000, 1000, 90, 'confirmed');
insert into public.alert (id, tenant_id, location_id, kind, menu_item_id, value, data, updated_at)
values (:ALERT, :TA, :LOC, 'margin_breach', :TACO, 90, '{"target_food_cost_pct": "35"}', pg_temp.at('02:00')::timestamptz);
select is((select count(*) from public.dish_cost_snapshot s where s.menu_item_id = :TACO and s.date = '2026-12-09'
           and s.cost = 1000), 1::bigint, 'the 9th has its cost');
select set_config('app.now', '2026-12-10 14:00 America/Mexico_City', true);
select is(app.business_today(:LOC), '2026-12-10'::date, 'on the 10th in the afternoon');
select is((select d.over_target from app.dish_costs(:LOC, '2026-12-10', :TACO) d), true, 'the taco is over its goal today');
select app.refresh_alerts();
select is((select a.status from public.alert a where a.id = :ALERT), 'resolved',
          'the alert judged on the 8th ends: the 9th, a later business day, reached the goal');

-- app.today, the tests' and the nightly's day hook, still wins ----------------------------------
select set_config('app.today', '2026-01-15', true);
select is(app.business_today(:LOC), '2026-01-15'::date, 'app.today wins over the clock');
select set_config('app.today', '', true);

select * from finish();
rollback;
