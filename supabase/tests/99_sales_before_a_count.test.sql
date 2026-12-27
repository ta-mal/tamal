-- TM-1463: what was counted wins over what happened before it and arrived after it
-- (migrations/20261224180000_sales_before_a_count.sql; a cancelled purchase, 20261224230000_supplier_invoices.sql). A tenant of this test's own; rolled back.
--
-- Each case is a shop `n` of its own: 1000 g of an ingredient at 0.10 pesos and a dish that takes 10 g of it. The case's story ends in
-- pg_temp.books(n): stock / shortage the counts found / taken by sales / wasted, in grams.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001463'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000001463'''
\set LOC2 '''a2a2a2a2-0000-7000-8000-000000001463'''
\set OWN '''11111111-1111-4111-8111-111111111463'''
\set ORD '''0e0e0e0e-0000-7000-8000-000000001463'''

insert into public.tenant (id, name) values (:TA, 'Taquería de los conteos');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :LOC, 'Centro', 'America/Mexico_City'), (:TA, :LOC2, 'Norte', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :OWN, 'owner', null, true);
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, opened_at, opened_by, assigned_to, device_id,
                              client_updated_at, change_seq)
values (:ORD, :TA, :LOC, current_date, 'T-1463', 'dine_in', 'open', now(), :OWN, :OWN, gen_random_uuid(), now(), 0);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values ('c0c0c0c0-0000-7000-8000-000000001463', :TA, :LOC, :ORD, 1);
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', :TA,
  'app_user_id', :OWN, 'app_role', 'owner', 'session', 'account', 'location_ids', null, 'all_locations', true)::text, true);

create function pg_temp.id(what text, n int) returns uuid language sql immutable as $$ select md5('1463 ' || what || n)::uuid $$;

create function pg_temp.shop(n int) returns void language sql as $$
  insert into public.ingredient (id, tenant_id, name, base_unit) values (pg_temp.id('ing', n), 'aaaaaaaa-0000-7000-8000-000000001463', 'Queso ' || n, 'g');
  insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source)
  values ('aaaaaaaa-0000-7000-8000-000000001463', pg_temp.id('ing', n), 0.1, '2020-01-01', 'manual');
  insert into public.menu_item (id, tenant_id, name) values (pg_temp.id('dish', n), 'aaaaaaaa-0000-7000-8000-000000001463', 'Quesadilla ' || n);
  insert into public.recipe (id, tenant_id, menu_item_id, recipe_version, status)
  values (pg_temp.id('recipe', n), 'aaaaaaaa-0000-7000-8000-000000001463', pg_temp.id('dish', n), 1, 'confirmed');
  insert into public.recipe_line (tenant_id, recipe_id, ingredient_id, qty_base)
  values ('aaaaaaaa-0000-7000-8000-000000001463', pg_temp.id('recipe', n), pg_temp.id('ing', n), 10);
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, occurred_at, business_date, source_type, source_id)
  values ('aaaaaaaa-0000-7000-8000-000000001463', 'a1a1a1a1-0000-7000-8000-000000001463', pg_temp.id('ing', n), 'opening_balance', 1000,
          now() - interval '9 days', current_date - 9, 'adjustment', gen_random_uuid());
$$;

-- Two dishes (20 g), sent to the kitchen that long ago; the job has not seen the line yet.
create function pg_temp.sell(n int, ago interval) returns void language sql as $$
  insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price, tax_rate, created_at_device,
                                     created_by, device_id, sent_at, gross, discount_total, net, tax, modifiers)
  values (pg_temp.id('line', n), 'aaaaaaaa-0000-7000-8000-000000001463', 'a1a1a1a1-0000-7000-8000-000000001463',
          '0e0e0e0e-0000-7000-8000-000000001463', 'c0c0c0c0-0000-7000-8000-000000001463', pg_temp.id('dish', n), 'Quesadilla', 2, 100, 0.16,
          now() - ago, '11111111-1111-4111-8111-111111111463', gen_random_uuid(), now() - ago, 200, 0, 200, 28, '[]')
$$;

create function pg_temp.void(n int, prepared boolean) returns void language sql as $$
  update public.pos_order_line set void_at = now(), void_by = created_by, void_reason_code = 'error', void_was_prepared = prepared
  where id = pg_temp.id('line', n)
$$;

create function pg_temp.job() returns jsonb language sql as $$ select app.deplete_sales(500, 'aaaaaaaa-0000-7000-8000-000000001463') $$;

-- A count closed that long ago (one transaction has one now(), so its moment is moved after).
create function pg_temp.count(n int, grams int, ago interval default '0', loc uuid default 'a1a1a1a1-0000-7000-8000-000000001463')
returns uuid language plpgsql as $$
declare
  c uuid;
begin
  c := app.create_quick_count(jsonb_build_object('location_id', loc, 'lines', jsonb_build_array(jsonb_build_object(
    'ingredient_id', pg_temp.id('ing', n), 'entries', jsonb_build_array(jsonb_build_object('qty', grams::text, 'unit', 'g'))))));
  update public.stock_count set started_at = now() - ago, closed_at = now() - ago where id = c;
  return c;
end
$$;

create function pg_temp.books(n int) returns text language sql as $$
  select concat_ws(' / ',
    (select trim_scale(on_hand) from public.stock_level where ingredient_id = pg_temp.id('ing', n) and location_id = 'a1a1a1a1-0000-7000-8000-000000001463'),
    trim_scale(coalesce(- sum(qty_delta) filter (where kind = 'count_adjustment'), 0)),
    trim_scale(coalesce(- sum(qty_delta) filter (where kind in ('sale', 'sale_return')), 0)),
    trim_scale(coalesce(- sum(qty_delta) filter (where kind = 'waste'), 0)))
  from public.stock_movement where ingredient_id = pg_temp.id('ing', n) and location_id = 'a1a1a1a1-0000-7000-8000-000000001463'
$$;

create function pg_temp.found(c uuid) returns numeric language sql as $$
  select trim_scale(coalesce(sum(qty_delta), 0)) from public.stock_movement where source_type = 'stock_count' and source_id = c
$$;

create function pg_temp.statement() returns text language sql as $$
  select sum(inventory_shortage)::text from app.income_statement_days('aaaaaaaa-0000-7000-8000-000000001463',
    array['a1a1a1a1-0000-7000-8000-000000001463']::uuid[], current_date - 9, current_date + 1)
$$;

-- The line arrives after the count -----------------------------------------------------------------------------------
select pg_temp.shop(1);
select pg_temp.sell(1, '1 hour');
select set_config('t.c1', pg_temp.count(1, 970)::text, true);
select is(pg_temp.books(1), '970 / 30 / 0 / 0', 'the count finds 30 g missing: 20 of them are the sale it does not know');
select is(pg_temp.job() ->> 'sold', '1', 'the sale is taken');
select is(pg_temp.books(1), '970 / 10 / 20 / 0', 'the stock stays as counted and the shortage shrinks by what was sold');
select is(pg_temp.statement(), '100', 'the income statement reads the shortage left, 10 g at 0.10');
select is((select value from public.stock_movement where kind = 'sale' and ingredient_id = pg_temp.id('ing', 1)), -200::bigint, 'and the sale keeps its cost');
select is(pg_temp.job() ->> 'sold', '0', 'a second run finds nothing');
select app.deplete_sale_line(pg_temp.id('line', 1), pg_temp.id('recipe', 1), current_date);
select is(pg_temp.books(1), '970 / 10 / 20 / 0', 'and taking the same line again adds nothing');
select app.undo_stock_count(current_setting('t.c1')::uuid);
select is(pg_temp.books(1), '980 / 0 / 20 / 0', 'undoing the count leaves the sale alone, as if nobody had counted');
select is(pg_temp.statement(), '0', 'with no shortage');
select pg_temp.void(1, false);
select pg_temp.job();
select is(pg_temp.books(1), '1000 / 0 / 0 / 0', 'and a void after that gives the food back to a stock nobody counted');

select pg_temp.shop(2);
select pg_temp.sell(2, '1 hour');
select pg_temp.count(2, 990);
select pg_temp.job();
select is(pg_temp.books(2), '990 / -10 / 20 / 0', 'a shortage smaller than the sale was a surplus');

select pg_temp.shop(3);
select pg_temp.sell(3, '1 hour');
select pg_temp.count(3, 1000);
select pg_temp.job();
select is(pg_temp.books(3), '1000 / -20 / 20 / 0', 'a count that moved nothing is still a count');

-- The line is not before the count, or the count is not of it -----------------------------------------------------------
select pg_temp.shop(4);
select pg_temp.sell(4, '0');
select pg_temp.count(4, 970);
select pg_temp.job();
select is(pg_temp.books(4), '950 / 30 / 20 / 0', 'a line of the very instant of the count is not before it');

select pg_temp.shop(5);
select pg_temp.sell(5, '1 hour');
select pg_temp.job();
select pg_temp.count(5, 970);
select pg_temp.job();
select is(pg_temp.books(5), '970 / 10 / 20 / 0', 'a line taken before the count was already in what it expected');

select pg_temp.shop(6);
select pg_temp.sell(6, '1 hour');
select pg_temp.count(6, 700, '0', :LOC2);
select pg_temp.count(5, 970);
select pg_temp.job();
select is(pg_temp.books(6), '980 / 0 / 20 / 0', 'the count of another branch, or of another ingredient, says nothing');

-- Several counts: the first one after the sale is the one that missed it --------------------------------------------------
select pg_temp.shop(7);
select pg_temp.sell(7, '3 hours');
select set_config('t.c7a', pg_temp.count(7, 970, '2 hours')::text, true), set_config('t.c7b', pg_temp.count(7, 960, '1 hour')::text, true);
select pg_temp.job();
select is(pg_temp.books(7), '960 / 20 / 20 / 0', 'the last count stands');
select is(pg_temp.found(current_setting('t.c7a')::uuid) || ' ' || pg_temp.found(current_setting('t.c7b')::uuid), '-10 -10',
          'the first count shrinks; the second had started from the first');

select pg_temp.shop(8);
select pg_temp.sell(8, '90 minutes');
select set_config('t.c8a', pg_temp.count(8, 970, '2 hours')::text, true), set_config('t.c8b', pg_temp.count(8, 940, '1 hour')::text, true);
select pg_temp.job();
select is(pg_temp.books(8) || ' ' || pg_temp.found(current_setting('t.c8a')::uuid) || ' ' || pg_temp.found(current_setting('t.c8b')::uuid),
          '940 / 40 / 20 / 0 -30 -10', 'a sale between two counts belongs to the second');

-- On the count's own day, at its cost ----------------------------------------------------------------------------------
select pg_temp.shop(9);
select pg_temp.sell(9, '4 days');
select set_config('t.c9', pg_temp.count(9, 970, '3 days')::text, true);
update public.stock_count_expected x set unit_cost = 0.2 from public.stock_count_line l
where l.id = x.count_line_id and l.count_id = current_setting('t.c9')::uuid;
select pg_temp.job();
select results_eq(
  $$ select trim_scale(qty_delta), trim_scale(unit_cost), value, occurred_at, business_date from public.stock_movement
     where source_id = current_setting('t.c9')::uuid and qty_delta > 0 $$,
  $$ select 20::numeric, 0.2, 400::bigint, now() - interval '3 days',
            app.menu_business_day('aaaaaaaa-0000-7000-8000-000000001463', 'a1a1a1a1-0000-7000-8000-000000001463', now() - interval '3 days') $$,
  'the correction is the count''s: its moment, its day, its cost');

-- The line is voided later ---------------------------------------------------------------------------------------------
select pg_temp.shop(10);
select pg_temp.sell(10, '1 hour');
select pg_temp.count(10, 970);
select pg_temp.job();
select pg_temp.void(10, false);
select is(pg_temp.job() ->> 'returned', '1', 'a void before preparation');
select is(pg_temp.books(10), '970 / 30 / 0 / 0', 'the food was on the counted shelf: the stock stays and the shortage was real');

select pg_temp.shop(11);
select pg_temp.sell(11, '1 hour');
select pg_temp.job();
select pg_temp.count(11, 970);
select pg_temp.void(11, false);
select pg_temp.job();
select is(pg_temp.books(11), '970 / 30 / 0 / 0', 'the same when the sale was taken before the count');

select pg_temp.shop(12);
select pg_temp.sell(12, '1 hour');
select pg_temp.count(12, 970);
select pg_temp.job();
select pg_temp.void(12, true);
select is(pg_temp.job() ->> 'wasted', '1', 'a void after preparation');
select is(pg_temp.books(12), '970 / 10 / 0 / 20', 'the food had left the shelf: waste, not a sale, and the same shortage');
select pg_temp.void(12, false);
select is(pg_temp.job() ->> 'unwasted', '1', 'it turns out it was not prepared');
select is(pg_temp.books(12), '970 / 30 / 0 / 0', 'so the food was there when it was counted');
select pg_temp.void(12, true);
select pg_temp.job();
select is(pg_temp.books(12), '970 / 10 / 0 / 20', 'and prepared again');

-- Waste written down late follows the same rule ----------------------------------------------------------------------------
select pg_temp.shop(13);
select pg_temp.count(13, 970);
select set_config('t.w', app.create_waste(jsonb_build_object('location_id', :LOC, 'subject_kind', 'ingredient', 'subject_id', pg_temp.id('ing', 13),
  'qty', '20', 'unit', 'g', 'reason_code', 'other', 'occurred_at', now() - interval '1 hour')) ->> 'id', true);
select is(pg_temp.books(13), '970 / 10 / 0 / 20', 'waste of before the count explains part of its shortage');
select app.undo_waste(current_setting('t.w')::uuid);
select is(pg_temp.books(13), '970 / 30 / 0 / 0', 'and undone, it no longer does');

-- TM-202: a purchase cancelled after the count ---------------------------------------------------------------------------
create function pg_temp.buy(n int) returns uuid language sql as $$
  select app.create_receipt(jsonb_build_object('location_id', 'a1a1a1a1-0000-7000-8000-000000001463', 'ingredient_id', pg_temp.id('ing', n),
    'qty', '500', 'unit', 'g', 'paid', 5000, 'includes_iva', false))
$$;

select pg_temp.shop(14);
select set_config('t.p', pg_temp.buy(14)::text, true), set_config('t.c14', pg_temp.count(14, 1470, '-1 hour')::text, true);
select is(pg_temp.books(14), '1470 / 30 / 0 / 0', 'bought 500 g, and a count finds 30 missing');
select is(app.purchase_cancel_preview(current_setting('t.p')::uuid) -> 'below_zero', '[]', 'cancelling takes nothing below zero');
select app.reverse_purchase(current_setting('t.p')::uuid);
select is(pg_temp.books(14), '1470 / -470 / 0 / 0', 'cancelled, the stock is what was counted and the shortage shrinks by the purchase');
select app.undo_stock_count(current_setting('t.c14')::uuid);
select is(pg_temp.books(14), '1000 / 0 / 0 / 0', 'and undoing the count leaves neither');

select pg_temp.shop(15);
select pg_temp.count(15, 970, '1 hour');
select set_config('t.p', pg_temp.buy(15)::text, true);
select app.reverse_purchase(current_setting('t.p')::uuid);
select is(pg_temp.books(15), '970 / 30 / 0 / 0', 'a purchase of after the count goes whole');

-- A dish made again (TM-1605, 20261227180000_remake_uses_stock.sql) left the shelf when it was remade, not when it was first sent --------
create function pg_temp.remake(n int, ago interval) returns void language sql as $$
  insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id, data)
  values ('aaaaaaaa-0000-7000-8000-000000001463', 'a1a1a1a1-0000-7000-8000-000000001463', '0e0e0e0e-0000-7000-8000-000000001463',
          'line_remade', now() - ago, '11111111-1111-4111-8111-111111111463', gen_random_uuid(),
          jsonb_build_object('line_id', pg_temp.id('line', n)))
$$;

select pg_temp.shop(16);
select pg_temp.sell(16, '2 hours');
select pg_temp.remake(16, '1 hour');
select pg_temp.count(16, 955);
select is(pg_temp.job() ->> 'remade', '1', 'the remake arrives after the count that missed it');
select is(pg_temp.books(16), '955 / 5 / 20 / 20', 'the stock stays as counted: 40 of the 45 g missing are the dish and its remake');
select pg_temp.void(16, false);
select is(pg_temp.job() ->> 'unwasted', '1', 'then the dish is taken off');
select is(pg_temp.books(16), '955 / 45 / 0 / 0', 'the stock still stays as counted');

select pg_temp.shop(17);
select pg_temp.sell(17, '2 hours');
select pg_temp.count(17, 980, '1 hour');
select pg_temp.remake(17, '30 minutes');
select pg_temp.job();
select is(pg_temp.books(17), '960 / 0 / 20 / 20', 'a dish sent before the count and made again after it: only the remake lowers the stock');

select is((select count(*) from public.stock_level s where s.tenant_id = :TA and s.on_hand <> (select sum(m.qty_delta) from public.stock_movement m
           where m.tenant_id = s.tenant_id and m.location_id = s.location_id and m.ingredient_id = s.ingredient_id)), 0::bigint, 'every stock is its ledger');
select ok(not has_function_privilege('authenticated', 'app.keep_counted_stock()', 'execute')
          and not has_function_privilege('service_role', 'app.keep_counted_stock()', 'execute'), 'no one calls it');

select * from finish();
rollback;
