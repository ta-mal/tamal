-- TM-184: preparations have no stock (migrations/20261224160000_simple_inventory.sql). A tenant of this test's own; rolled back.
-- The routes (receipts, waste, counts, the typed cost) are tested in apps/api/tests/pos/test_stock_entries_route_db.py.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000184'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000000184'''
\set TOMATO '''11111111-0000-7000-8000-000000000184'''
\set CHILE '''22222222-0000-7000-8000-000000000184'''
\set ADOBO '''33333333-0000-7000-8000-000000000184'''
\set SALSA '''44444444-0000-7000-8000-000000000184'''
\set TACO '''55555555-0000-7000-8000-000000000184'''
\set R_ADOBO '''6a6a6a6a-0000-7000-8000-000000000184'''
\set R_SALSA '''6b6b6b6b-0000-7000-8000-000000000184'''
\set R_SALSA2 '''6c6c6c6c-0000-7000-8000-000000000184'''
\set R_TACO '''6d6d6d6d-0000-7000-8000-000000000184'''
\set OPT '''77777777-0000-7000-8000-000000000184'''
\set ORD '''0e0e0e0e-0000-7000-8000-000000000184'''
\set DAY '''2099-03-15'''

insert into public.tenant (id, name) values (:TA, 'Taquería sin existencias de preparaciones');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :LOC, 'Centro', 'America/Mexico_City');
insert into public.ingredient (id, tenant_id, name, base_unit, is_prepared, default_yield_pct)
values (:TOMATO, :TA, 'Jitomate', 'g', false, 80), (:CHILE, :TA, 'Chile', 'g', false, 100), (:ADOBO, :TA, 'Adobo', 'g', true, 100),
       (:SALSA, :TA, 'Salsa', 'ml', true, 100);
insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source)
values (:TA, :TOMATO, 0.0217, '2099-01-01', 'manual'), (:TA, :CHILE, 0.1033, '2099-01-01', 'manual');
insert into public.menu_item (id, tenant_id, name) values (:TACO, :TA, 'Taco');
-- a taco has 30 ml of salsa (and 7 g of chile); 900 ml of salsa have 500 g of tomato (clean) and 40 g of adobo; 70 g of adobo, 50 g of
-- chile. From March 16 the salsa is only tomato.
insert into public.recipe (id, tenant_id, menu_item_id, produces_ingredient_id, recipe_version, yield_qty, status, effective_from, effective_to)
values (:R_ADOBO, :TA, null, :ADOBO, 1, 70, 'confirmed', null, null), (:R_SALSA, :TA, null, :SALSA, 1, 900, 'confirmed', null, :DAY),
       (:R_SALSA2, :TA, null, :SALSA, 2, 1000, 'confirmed', '2099-03-16', null), (:R_TACO, :TA, :TACO, null, 1, null, 'confirmed', null, null);
insert into public.recipe_line (tenant_id, recipe_id, ingredient_id, sub_recipe_id, qty_base)
values (:TA, :R_ADOBO, :CHILE, null, 50), (:TA, :R_SALSA, :TOMATO, null, 500), (:TA, :R_SALSA, null, :R_ADOBO, 40),
       (:TA, :R_SALSA2, :TOMATO, null, 400), (:TA, :R_TACO, null, :R_SALSA, 30), (:TA, :R_TACO, :CHILE, null, 7);

create function pg_temp.bought(recipe uuid, ingredient uuid, qty numeric, day date) returns table (name text, q numeric) language sql as $$
  select i.name, round(sum(x.qty), 6) from app.explode_to_bought('aaaaaaaa-0000-7000-8000-000000000184', recipe, ingredient, qty, day) x
  join public.ingredient i on i.id = x.ingredient_id group by i.name order by i.name
$$;

-- 3 tacos: 90 ml of salsa = 0.1 of a batch: 50 / 0.8 = 62.5 g of tomato and 4 g of adobo = 2.857143 g of chile; plus 21 g of chile
select results_eq($$ select * from pg_temp.bought('6d6d6d6d-0000-7000-8000-000000000184', null, 3, '2099-03-15') $$,
                  $$ values ('Chile', 23.857143), ('Jitomate', 62.5) $$, 'a dish is what was bought, at any depth');
select results_eq($$ select * from pg_temp.bought('6d6d6d6d-0000-7000-8000-000000000184', null, 3, '2099-03-16') $$,
                  $$ values ('Chile', 21.000000), ('Jitomate', 45.000000) $$, 'each day takes the sub-recipe in effect that day');
select results_eq($$ select * from pg_temp.bought(null, '11111111-0000-7000-8000-000000000184', -5, '2099-03-15') $$,
                  $$ values ('Jitomate', -5.000000) $$, 'a bought ingredient is itself, with its sign and no yield');
select ok(abs((select sum(x.qty * app.ingredient_cost(x.ingredient_id, false, :DAY) * 100) from app.explode_to_bought(:TA, :R_TACO, null, 1, :DAY) x)
              - (select cost from app.recipe_cost(:R_TACO, :DAY))) < 0.0001, 'and it is worth what the dish costs');

-- A sale: the option adds 9 ml of salsa and takes 7 g of chile off ------------------------------------------------
insert into public.modifier_group (id, tenant_id, name) values ('88888888-0000-7000-8000-000000000184', :TA, 'Extras');
insert into public.modifier_option (id, tenant_id, group_id, name) values (:OPT, :TA, '88888888-0000-7000-8000-000000000184', 'Más salsa');
insert into public.modifier_option_effect (tenant_id, option_id, ingredient_id, qty_delta) values (:TA, :OPT, :SALSA, 9), (:TA, :OPT, :CHILE, -7);
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, opened_at, opened_by, assigned_to, device_id,
                              client_updated_at, change_seq)
values (:ORD, :TA, :LOC, :DAY, 'T-184', 'dine_in', 'open', '2099-03-15 18:00+00', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
        '2099-03-15 18:00+00', 0);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values ('c0c0c0c0-0000-7000-8000-000000000184', :TA, :LOC, :ORD, 1);
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price, tax_rate, created_at_device,
                                   created_by, device_id, sent_at, gross, discount_total, net, tax, modifiers)
select l::uuid, :TA, :LOC, :ORD, 'c0c0c0c0-0000-7000-8000-000000000184', :TACO, 'Taco', 2, 100, 0.16, '2099-03-15 18:00+00', gen_random_uuid(),
       gen_random_uuid(), '2099-03-15 18:00+00', 200, 0, 200, 28, m::jsonb
from (values ('91919191-0000-7000-8000-000000000184', '[{"option_id": "77777777-0000-7000-8000-000000000184", "qty": 1}]'),
             ('92929292-0000-7000-8000-000000000184', '[]')) v (l, m);
select is(app.deplete_sale_line('91919191-0000-7000-8000-000000000184', :R_TACO, :DAY), 2, 'a line writes one movement per bought ingredient');
select results_eq($$ select i.name, m.qty_delta from public.stock_movement m join public.ingredient i on i.id = m.ingredient_id
                     where m.source_line_id = '91919191-0000-7000-8000-000000000184' order by 1 $$,
                  -- 78 ml of salsa: 43.333333 / 0.8 of tomato, 3.466667 of adobo = 2.476190 of chile; the 14 g of chile are off
                  $$ values ('Chile', -2.476190), ('Jitomate', -54.166667) $$, 'an option''s preparation is exploded too');

-- A line taken before TM-184 took the preparation itself: its void gives back exactly that -----------------------------
insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at, business_date,
                                   source_type, source_id, source_line_id)
select :TA, :LOC, i::uuid, 'sale', q, 0.01, round(q)::bigint, '2099-03-15 18:00+00', :DAY, 'order_line', :ORD, '92929292-0000-7000-8000-000000000184'
from (values ('44444444-0000-7000-8000-000000000184', -60), ('22222222-0000-7000-8000-000000000184', -14)) v (i, q);
update public.pos_order_line set void_at = '2099-03-15 19:00+00', void_by = gen_random_uuid(), void_reason_code = 'error', void_was_prepared = true
where id = '92929292-0000-7000-8000-000000000184';
select is(app.void_sale_line('92929292-0000-7000-8000-000000000184'), 'wasted', 'a cooked line of before is wasted');
select is((select on_hand from public.stock_level where tenant_id = :TA and ingredient_id = :SALSA), -60::numeric, 'as the preparation it took, once');
select is(app.unwaste_sale_line(:TA, '92929292-0000-7000-8000-000000000184'), 'unwasted', 'the waste is undone');
select is((select on_hand from public.stock_level where tenant_id = :TA and ingredient_id = :SALSA), 0::numeric, 'and the preparation is back to zero');
select is((select count(*) from public.stock_movement where tenant_id = :TA and ingredient_id = :TOMATO and source_line_id <> '91919191-0000-7000-8000-000000000184'),
          0::bigint, 'nothing it never took comes back');

-- Nothing is invented ------------------------------------------------------------------------------------------------
update public.recipe set yield_qty = null where id = :R_ADOBO;
select throws_ok($$ select * from pg_temp.bought('6d6d6d6d-0000-7000-8000-000000000184', null, 1, '2099-03-15') $$, '22023', null,
                 'a preparation that does not say its yield raises');
update public.recipe set yield_qty = 70, effective_to = '2099-03-01' where id = :R_ADOBO;
select throws_ok($$ select * from pg_temp.bought('6d6d6d6d-0000-7000-8000-000000000184', null, 1, '2099-03-15') $$, '22023', null,
                 'and so does one with no recipe in effect');

-- Who may call what --------------------------------------------------------------------------------------------------
select is((select count(*) from unnest(array['app.create_receipt(jsonb, text)', 'app.reverse_purchase(uuid, text)', 'app.create_waste(jsonb, text)',
             'app.undo_waste(uuid, text)', 'app.create_quick_count(jsonb, text)', 'app.undo_stock_count(uuid, text)']) f
           where has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute')
             and not has_function_privilege('service_role', f, 'execute')), 6::bigint, 'the writes are for a person''s session only');
select is((select count(*) from unnest(array['app.explode_to_bought(uuid, uuid, uuid, numeric, date, int)', 'app.unwaste_entry(uuid, uuid)',
             'app.waste_doc(uuid, uuid)', 'app.set_ingredient_price(uuid, uuid, numeric, text)', 'app.recost_ingredient(uuid, uuid, date)']) f
           where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('service_role', f, 'execute')), 0::bigint,
          'the pieces are the database''s');

select * from finish();
rollback;
