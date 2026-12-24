-- TM-1236: the food-cost target is per menu category, with an optional override per dish
-- (supabase/migrations/20261224140000_food_cost_target_per_category.sql). Effective target of a dish = its
-- own, else its category's, else the restaurant's (32 when the tenant never saved one). Clearing a level
-- (null) falls back. app.dish_costs (over target, suggested price, target_source), the alert evaluator and
-- api.get_cost_alerts use the effective one. Everything runs in this transaction on its own tenants.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001236'''
\set LA '''a1a1a1a1-0000-7000-8000-000000001236'''
\set TB '''bbbbbbbb-0000-7000-8000-000000001236'''
\set LB '''b1b1b1b1-0000-7000-8000-000000001236'''
\set OWN '''11111111-1111-4111-8111-111111111236'''
\set WAIT '''33333333-3333-4333-8333-333333331236'''
\set OWNB '''22222222-2222-4222-8222-222222221236'''
\set BEB '''c1000000-0000-7000-8000-000000001236'''
\set TAC '''c2000000-0000-7000-8000-000000001236'''
\set CATB '''c3000000-0000-7000-8000-000000001236'''
\set BEER '''17000000-0000-7000-8000-000000000001'''
\set TACO '''17000000-0000-7000-8000-000000000002'''
\set TACO2 '''17000000-0000-7000-8000-000000000003'''
\set ITEMB '''17000000-0000-7000-8000-000000000004'''

insert into public.tenant (id, name) values (:TA, 'Taquería'), (:TB, 'Otra taquería');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :LA, 'Centro', 'America/Mexico_City'), (:TB, :LB, 'Única', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:WAIT, 'Mesero'), (:OWNB, 'Dueño B');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :WAIT, 'waiter', null, true), (:TB, :OWNB, 'owner', null, true);
insert into public.menu_category (tenant_id, id, location_id, name) values
  (:TA, :BEB, null, 'Bebidas'), (:TA, :TAC, null, 'Tacos'), (:TB, :CATB, null, 'Todo');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind) values
  (:TA, :BEER, null, 'Cerveza', :BEB, 'dish'), (:TA, :TACO, null, 'Taco', :TAC, 'dish'),
  (:TA, :TACO2, null, 'Alambre', :TAC, 'dish'), (:TB, :ITEMB, null, 'Platillo B', :CATB, 'dish');
-- 11600 with IVA = 10000 net: the cost in centavos is its food cost % x 100
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, tax_rate, effective_from)
select :TA, :LA, i, 11600, 0.16, '2026-12-01' from (values (:BEER::uuid), (:TACO), (:TACO2)) v(i);
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, tax_rate, effective_from)
values (:TB, :LB, :ITEMB, 11600, 0.16, '2026-12-01');
insert into public.dish_cost_snapshot (tenant_id, menu_item_id, location_id, date, cost, price_net, margin, food_cost_pct, confidence)
values (:TA, :BEER, :LA, '2026-12-20', 2500, 10000, 7500, 25, 'confirmed'),
       (:TA, :TACO, :LA, '2026-12-20', 3100, 10000, 6900, 31, 'confirmed'),
       (:TA, :TACO2, :LA, '2026-12-20', 3500, 10000, 6500, 35, 'confirmed'),
       (:TB, :ITEMB, :LB, '2026-12-20', 5000, 10000, 5000, 50, 'confirmed');

\set CLAIMS_OWN '''{"app_role":"owner","session":"account","tenant_id":"aaaaaaaa-0000-7000-8000-000000001236","app_user_id":"11111111-1111-4111-8111-111111111236","location_ids":null}'''
\set CLAIMS_WAIT '''{"app_role":"waiter","session":"account","tenant_id":"aaaaaaaa-0000-7000-8000-000000001236","app_user_id":"33333333-3333-4333-8333-333333331236","location_ids":null}'''
\set CLAIMS_OWNB '''{"app_role":"owner","session":"account","tenant_id":"bbbbbbbb-0000-7000-8000-000000001236","app_user_id":"22222222-2222-4222-8222-222222221236","location_ids":null}'''

-- any statement as a caller: its result as text, or 'ERR <sqlstate>'
create function pg_temp.as_caller(claims text, sql text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', claims, true);
  perform set_config('app.today', '2026-12-20', true);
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

-- name:target:source:over:suggested of every dish of the location, as the caller
create function pg_temp.costs(claims text, loc uuid default 'a1a1a1a1-0000-7000-8000-000000001236') returns text
language sql as $$
  select pg_temp.as_caller(claims, format($q$
    select coalesce(string_agg(d.name || ':' || trim_scale(d.target) || ':' || d.target_source || ':' || d.over_target
                               || ':' || coalesce(d.suggested_price::text, '-'), ' | ' order by d.name), '')
    from app.dish_costs(%L, '2026-12-20') d$q$, loc))
$$;


-- columns ---------------------------------------------------------------------------------------------
select is((select count(*) from public.menu_category where target_food_cost_pct is not null), 0::bigint, 'no category has a target until one is set');
select throws_ok($$update public.menu_category set target_food_cost_pct = 101$$, '23514', null, 'a category target over 100 is refused by the table');
select throws_ok($$update public.menu_item set target_food_cost_pct = -1$$, '23514', null, 'a dish target under 0 too');

-- 1. the restaurant's target only (32 when unset) -----------------------------------------------------------
select is(pg_temp.costs(:CLAIMS_OWN),
  'Alambre:32:restaurant:true:' || app.suggested_price(3500, 32, 0.16) || ' | Cerveza:32:restaurant:false:- | Taco:32:restaurant:false:-',
  'with no target set anywhere: the restaurant''s 32 (a settings-less tenant), 35 % is over, 25 and 31 are not');
update public.tenant set settings = jsonb_build_object('target_food_cost_pct', '36') where id = :TA;
select is(pg_temp.costs(:CLAIMS_OWN),
  'Alambre:36:restaurant:false:- | Cerveza:36:restaurant:false:- | Taco:36:restaurant:false:-',
  'the tenant setting is the restaurant level (36)');

-- 2. a category target beats the restaurant's -------------------------------------------------------------
select is(pg_temp.as_caller(:CLAIMS_WAIT, format('select outcome from app.update_menu_category(%L, %L, null, ''r'')', :BEB, '{"target_food_cost_pct": "20"}')),
  'ERR 42501', 'a waiter cannot set a category target');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_category(%L, %L, null, ''r'')', :BEB, '{"target_food_cost_pct": "20"}')),
  'changed', 'the owner sets Bebidas to 20');
select is((select target_food_cost_pct from public.menu_category where id = :BEB), 20::numeric, 'and it is stored');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_category(%L, %L, null, ''r'')', :BEB, '{"target_food_cost_pct": "20.0"}')),
  'same', 'the same target again changes nothing (20.0 is 20)');
select is(pg_temp.costs(:CLAIMS_OWN),
  'Alambre:36:restaurant:false:- | Cerveza:20:category:true:' || app.suggested_price(2500, 20, 0.16) || ' | Taco:36:restaurant:false:-',
  'the beer is over its category''s 20 and gets a suggested price at that target; the tacos keep the restaurant''s');
select is(app.suggested_price(2500, 20, 0.16), 14500::bigint, 'that price is $145 (cost 25 / 20 % x 1.16, up to the $5 step)');

-- 3. a dish target beats its category's -------------------------------------------------------------------
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_category(%L, %L, null, ''r'')', :TAC, '{"target_food_cost_pct": "30"}')),
  'changed', 'Tacos is set to 30');
select is(pg_temp.as_caller(:CLAIMS_WAIT, format('select outcome from app.update_menu_item(%L, %L, null, null, ''r'')', :TACO2, '{"target_food_cost_pct": "40"}')),
  'ERR 42501', 'a waiter cannot set a dish target');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_item(%L, %L, null, null, ''r'')', :TACO2, '{"target_food_cost_pct": "40"}')),
  'changed', 'the owner gives the alambre its own 40');
select is(pg_temp.costs(:CLAIMS_OWN),
  'Alambre:40:dish:false:- | Cerveza:20:category:true:14500 | Taco:30:category:true:' || app.suggested_price(3100, 30, 0.16),
  'dish 40 > category 30 > restaurant 36: the alambre (35 %) is within its own 40, the taco (31 %) is over its category''s 30');

-- 4. clearing a level falls back to the next ----------------------------------------------------------------
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_item(%L, %L, null, null, ''r'')', :TACO2, '{"target_food_cost_pct": null}')),
  'changed', 'a null clears the dish target');
select is(pg_temp.costs(:CLAIMS_OWN),
  'Alambre:30:category:true:' || app.suggested_price(3500, 30, 0.16) || ' | Cerveza:20:category:true:14500 | Taco:30:category:true:' || app.suggested_price(3100, 30, 0.16),
  'the alambre falls back to its category''s 30');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_category(%L, %L, null, ''r'')', :TAC, '{"target_food_cost_pct": null}')),
  'changed', 'a null clears the category target');
select is(pg_temp.costs(:CLAIMS_OWN),
  'Alambre:36:restaurant:false:- | Cerveza:20:category:true:14500 | Taco:36:restaurant:false:-',
  'the tacos fall back to the restaurant''s 36');
select is((select target_food_cost_pct from public.menu_item where id = :TACO2), null, 'cleared in the table');

-- 5. what a body may carry ----------------------------------------------------------------------------------
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_category(%L, %L, null, ''r'')', :TAC, '{"target_food_cost_pct": "101"}')),
  'ERR 22023', 'over 100 is refused');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_category(%L, %L, null, ''r'')', :TAC, '{"target_food_cost_pct": 30}')),
  'ERR 22023', 'a JSON number is refused (a percentage is a string, as the tenant setting)');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_item(%L, %L, null, null, ''r'')', :TACO2, '{"target_food_cost_pct": "-5"}')),
  'ERR 22023', 'a negative dish target is refused');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_item(%L, %L, null, null, ''r'')', :TACO2, '{"target_food_cost_pct": "abc"}')),
  'ERR 22023', 'and text that is not a number');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_item(%L, %L, null, null, ''r'')', :TACO2, '{"target_food_cost_pct": "0"}')),
  'changed', '0 is allowed, as the tenant setting allows it');
select is((select count(*) from public.audit_log where tenant_id = :TA and action = 'menu_item.updated' and entity_id = :TACO2
           and after ? 'target_food_cost_pct'), 3::bigint, 'each change of a dish target is one audit row (set 40, cleared, set 0)');
update public.menu_item set target_food_cost_pct = null where id = :TACO2;

-- 6. alerts use the effective target ------------------------------------------------------------------------------
-- breach above = the dish's target + 3 points: beer 20 -> 23 (25 % breaches), tacos 36 -> 39 (31, 35 do not)
create function pg_temp.evaluate(t uuid, d date) returns int language plpgsql as $$
declare n int;
begin
  set local role service_role;
  n := app.evaluate_cost_alerts(t, d, d);
  reset role;
  return n;
end $$;
select is(pg_temp.evaluate(:TA, '2026-12-20'), 1, 'one breach: the beer over its category''s 20 + 3');
select results_eq($$select m.name, a.value, a.threshold from public.alert a join public.menu_item m on m.id = a.menu_item_id
                    where a.tenant_id = 'aaaaaaaa-0000-7000-8000-000000001236' and a.kind = 'margin_breach'$$,
  $$values ('Cerveza'::text, 25::numeric, 23::numeric)$$, 'its threshold is the effective target + 3, not the restaurant''s');
select is(pg_temp.as_caller(:CLAIMS_OWN, format($q$select (api.get_cost_alerts('"last_7d"', %L) #> '{data,breaches}')::text$q$, :LA)),
  '[{"name": "Cerveza", "target": {"raw": 20, "text": "20.0%"}, "food_cost": {"raw": 25, "text": "25.0%"}, "menu_item_id": "17000000-0000-7000-8000-000000000001"}]',
  'api.get_cost_alerts lists the beer with the target it was judged against');
-- a taco target of 25 makes it breach too (31 > 28); the alambre's own 40 keeps it out (35 < 43)
update public.menu_category set target_food_cost_pct = 25 where id = :TAC;
update public.menu_item set target_food_cost_pct = 40 where id = :TACO2;
select is(pg_temp.as_caller(:CLAIMS_OWN, format($q$select (select string_agg(b ->> 'name' || ':' || (b #>> '{target,raw}'), ' | ' order by b ->> 'name')
    from jsonb_array_elements(api.get_cost_alerts('"last_7d"', %L) #> '{data,breaches}') b)$q$, :LA)),
  'Cerveza:20 | Taco:25', 'the taco breaches its category''s 25 + 3; the alambre does not, its own 40 holds');
select is(pg_temp.evaluate(:TA, '2026-12-20'), 1, 'the evaluator adds the taco only');
update public.menu_category set target_food_cost_pct = null where id = :TAC;
update public.menu_item set target_food_cost_pct = null where id = :TACO2;

-- 7. another tenant's targets are invisible ---------------------------------------------------------------------------
update public.menu_category set target_food_cost_pct = 5 where id = :CATB;
update public.menu_item set target_food_cost_pct = 6 where id = :ITEMB;
select is(pg_temp.costs(:CLAIMS_OWN, 'b1b1b1b1-0000-7000-8000-000000001236'), '', 'tenant A''s owner reads no dish costs at tenant B''s location');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select count(*)::text from public.menu_category where id = %L', :CATB)), '0',
  'nor its category (and so its target)');
select is((select source from app.effective_food_cost_target(:TA, :ITEMB)), 'restaurant', 'a dish of tenant B asked as tenant A resolves to the restaurant level');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_item(%L, %L, null, null, ''r'')', :ITEMB, '{"target_food_cost_pct": "10"}')),
  'ERR P0002', 'tenant A''s owner cannot set tenant B''s dish target (not found)');
select is(pg_temp.as_caller(:CLAIMS_OWN, format('select outcome from app.update_menu_category(%L, %L, null, ''r'')', :CATB, '{"target_food_cost_pct": "10"}')),
  'ERR P0002', 'nor its category''s');
select is(pg_temp.costs(:CLAIMS_OWNB, 'b1b1b1b1-0000-7000-8000-000000001236'), 'Platillo B:6:dish:true:' || app.suggested_price(5000, 6, 0.16),
  'tenant B reads its own: dish 6 > category 5 > restaurant 32');
select is(pg_temp.costs(:CLAIMS_OWN), 'Alambre:36:restaurant:false:- | Cerveza:20:category:true:14500 | Taco:36:restaurant:false:-',
  'and tenant A''s answer did not move');

-- 8. the privileges -----------------------------------------------------------------------------------------------------
select ok(has_function_privilege('authenticated', 'app.effective_food_cost_target(uuid, uuid)', 'execute'), 'the reads run as the caller');
select ok(has_function_privilege('service_role', 'app.dish_breach_above(uuid, uuid)', 'execute'), 'the evaluator runs as the backend');
select ok(not has_function_privilege('anon', 'app.effective_food_cost_target(uuid, uuid)', 'execute'), 'anon cannot');
select ok(not has_function_privilege('authenticated', 'app.menu_food_cost_target(jsonb)', 'execute'), 'the body check is the definers'' own');

select * from finish();
rollback;
