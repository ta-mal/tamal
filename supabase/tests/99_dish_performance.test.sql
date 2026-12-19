-- TM-1112: sales and theoretical cost per dish (migrations/20261219150000_dish_performance.sql). A tenant of this test's own; rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001112'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000001112'''
\set ORD '''0e0e0e0e-0000-7000-8000-000000001112'''
\set CHK '''c0c0c0c0-0000-7000-8000-000000001112'''
\set LINE '''1e1e1e1e-0000-7000-8000-000000001112'''
\set X '''d1d1d1d1-0000-7000-8000-000000001112'''
\set Z '''d2d2d2d2-0000-7000-8000-000000001112'''

insert into public.tenant (id, name, settings) values (:TA, 'Taquería de los platillos', app.starter_settings());
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff, closed_weekdays)
values (:TA, :LOC, 'Centro', 'America/Mexico_City', '04:00', '{}');

-- nothing sold: no row
select is((select count(*) from app.dish_performance(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31')), 0::bigint, 'no sales, no dishes');

insert into public.menu_item (tenant_id, id, name) values (:TA, :X, 'Taco'), (:TA, :Z, 'Ensalada');
insert into public.recipe (tenant_id, menu_item_id, recipe_version, status) values (:TA, :X, 1, 'confirmed');
insert into public.ingredient (tenant_id, id, name, base_unit) values (:TA, 'f1f1f1f1-0000-7000-8000-000000001112', 'Maiz', 'g');

-- one paid POS order of 11600 with IVA (10000 without) for the taco, and 5800 (5000) for the salad, which has no recipe
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, opened_at, opened_by, assigned_to, device_id,
                              closed_at, client_updated_at, change_seq)
values (:ORD, :TA, :LOC, '2099-03-15', 'T-1112', 'dine_in', 'closed', '2099-03-15 18:00+00',
        gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '2099-03-15 18:00+00', '2099-03-15 18:00+00', 0);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values (:CHK, :TA, :LOC, :ORD, 1);
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price, tax_rate,
                                   created_at_device, created_by, device_id, gross, discount_total, net, tax)
values (:LINE, :TA, :LOC, :ORD, :CHK, :X, 'Taco', 1, 11600, 0.16, '2099-03-15 18:00+00', gen_random_uuid(), gen_random_uuid(), 11600, 0, 11600, 1600);
insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at, business_date,
                                   source_type, source_id, source_line_id)
values (:TA, :LOC, 'f1f1f1f1-0000-7000-8000-000000001112', 'sale', -3, 10, -3000, '2099-03-15 18:00+00', '2099-03-15', 'order_line', :ORD, :LINE);

-- the sales are facts once there is a paid ticket of the POS source for the order
insert into public.sale_ticket (tenant_id, location_id, source_id, external_id, batch_id, business_date, subtotal, discount, tax, tip, total, status)
select :TA, :LOC, x.source_id, :ORD, x.batch_id, '2099-03-15', 15000, 0, 2400, 0, 17400, 'paid'
from app.pos_sales_batch(:TA, :LOC, '2099-03-15') x;
insert into public.sale_line (tenant_id, location_id, source_id, batch_id, ticket_id, menu_item_id, qty, unit_price, discount, tax, net, is_void)
select :TA, :LOC, t.source_id, t.batch_id, t.id, m.item, 1, m.gross, 0, m.gross - round(m.gross / 1.16), m.gross, false
from public.sale_ticket t cross join (values (:X::uuid, 11600), (:Z::uuid, 5800)) m (item, gross)
where t.tenant_id = :TA and t.external_id = :ORD::text;

select is((select net_sales from app.dish_performance(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31') where menu_item_id = :X), 10000::bigint, 'the taco: sales without IVA');
select is((select cost from app.dish_performance(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31') where menu_item_id = :X), 3000::bigint, 'the taco: what its line took, at cost');
select is((select has_recipe from app.dish_performance(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31') where menu_item_id = :X), true, 'the taco has a recipe');
select is((select row(net_sales, cost, has_recipe)::text from app.dish_performance(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31') where menu_item_id = :Z),
          '(5000,0,f)', 'the salad: sales, no cost, no recipe');
select is((select count(*) from app.dish_performance(:TA, array[:LOC]::uuid[], '2099-03-16', '2099-03-31')), 0::bigint, 'outside the range, nothing');
select is((select count(*) from app.dish_performance(:TA, array[]::uuid[], '2099-03-01', '2099-03-31')), 0::bigint, 'no location in scope, nothing');

-- the dishes' cost is the statement's cost of goods for the same range
select is((select sum(cost) from app.dish_performance(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31')),
          (select sum(cost_of_goods) from app.income_statement_days(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31')),
          'the dish costs add up to the statement''s cost of goods');

-- an imported (Soft Restaurant) day has no POS facts: its dish rows are left out
insert into public.source (id, tenant_id, kind) values ('50505050-0000-7000-8000-000000001112', :TA, 'sr_report');
insert into public.import_batch (id, tenant_id, source_id, location_id, parser, slice_key, status, applied_at)
values ('b0b0b0b0-0000-7000-8000-000000001112', :TA, '50505050-0000-7000-8000-000000001112', :LOC, 'sr_items@v1', 'sr:1112', 'applied', now());
insert into public.item_sales_agg (tenant_id, location_id, source_id, batch_id, period_from, period_to, menu_item_id, units, gross, discount, net)
values (:TA, :LOC, '50505050-0000-7000-8000-000000001112', 'b0b0b0b0-0000-7000-8000-000000001112', '2099-03-20', '2099-03-20', :Z, 4, 23200, 0, 23200);
select is((select sum(units) from app.v_item_sales_daily where location_id = :LOC and business_date = '2099-03-20'), 4::numeric, 'the import is in the sales view');
select is((select net_sales from app.dish_performance(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31') where menu_item_id = :Z), 5000::bigint,
          'but an imported day does not count for the dish');

-- the entry function: an account session of the tenant, in its own scope
\set OWN '''11111111-1111-4111-8111-111111111112'''
\set TB '''bbbbbbbb-0000-7000-8000-000000001112'''
\set LOCB '''b1b1b1b1-0000-7000-8000-000000001112'''
insert into public.tenant (id, name) values (:TB, 'Otra taquería');
insert into public.location (tenant_id, id, name, timezone) values (:TB, :LOCB, 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :OWN, 'owner', null, true);

create function pg_temp.as_caller(sess text, sql text) returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000001112',
    'app_user_id', '11111111-1111-4111-8111-111111111112', 'app_role', 'owner', 'session', sess, 'location_ids', null)::text, true);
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

select is(pg_temp.as_caller('account', $$select count(*)::text from app.read_dish_performance('2099-03-01', '2099-03-31', null)$$), '2', 'an owner reads the two dishes');
select is(pg_temp.as_caller('pin', $$select count(*)::text from app.read_dish_performance('2099-03-01', '2099-03-31', null)$$), 'ERR 42501', 'a PIN session is refused');
select is(pg_temp.as_caller('account', $$select count(*)::text from app.read_dish_performance('2099-03-01', '2099-03-31', 'b1b1b1b1-0000-7000-8000-000000001112')$$),
          'ERR P0002', 'another tenant''s location is not found');
select is(pg_temp.as_caller('account', $$select count(*)::text from app.read_dish_performance('2099-03-31', '2099-03-01', null)$$), 'ERR 22023', 'a range backwards is refused');
-- no session at all: the claims of the calls above stay set for the whole transaction (set_config is local), so clear them first
create function pg_temp.as_nobody(sql text) returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', '{}', true);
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
select is(pg_temp.as_nobody($$select count(*)::text from app.read_dish_performance('2099-03-01', '2099-03-31', null)$$), 'ERR 42501', 'a caller with no claims at all is refused');

-- the internal function is the database's; the read is for an account session only
select ok(not has_function_privilege('authenticated', 'app.dish_performance(uuid, uuid[], date, date)', 'execute'), 'the rows are not for clients');
select ok(not has_function_privilege('service_role', 'app.dish_performance(uuid, uuid[], date, date)', 'execute'), 'nor for the service role');
select ok(has_function_privilege('authenticated', 'app.read_dish_performance(date, date, uuid)', 'execute'), 'the read is for authenticated');
select ok(not has_function_privilege('anon', 'app.read_dish_performance(date, date, uuid)', 'execute'), 'not for anon');

select * from finish();
rollback;
