-- TM-196: the day-by-day lines of the income statement (migrations/20261215120000_income_statement_api.sql). A tenant of this test's own; rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000196'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000000196'''

insert into public.tenant (id, name, settings) values (:TA, 'Taquería del estado de resultados', app.starter_settings());
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff, closed_weekdays)
values (:TA, :LOC, 'Centro', 'America/Mexico_City', '04:00', '{1}');  -- closed on Mondays

-- one row per day of the range, all zeros with no data, and a closed weekday says so
select is((select count(*) from app.income_statement_days(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31')), 31::bigint, 'a row per day');
select is((select count(*) filter (where is_open) from app.income_statement_days(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31')), 26::bigint,
          'the five Mondays of March 2099 are closed');
select is((select sum(net_sales + cost_of_goods + expenses + payroll + card_fees + tips + discounts + waste_value + inventory_shortage)
           from app.income_statement_days(:TA, array[:LOC]::uuid[], '2099-03-01', '2099-03-31')), 0::numeric, 'no data is zero everywhere');

-- a card payment of 7500 (amount + tip) pays 7500 x 3.5 % x 1.16 = 304.5, half up 305; a cash one pays nothing
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, opened_at, opened_by, assigned_to, device_id,
                              closed_at, client_updated_at, change_seq)
values ('0e0e0e0e-0000-7000-8000-000000000196', :TA, :LOC, '2099-03-15', 'T-196', 'dine_in', 'closed', '2099-03-15 18:00+00',
        gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '2099-03-15 18:00+00', '2099-03-15 18:00+00', 0);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values ('c0c0c0c0-0000-7000-8000-000000000196', :TA, :LOC, '0e0e0e0e-0000-7000-8000-000000000196', 1);
insert into public.pos_payment (tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip, created_at_device, created_by, device_id)
select :TA, :LOC, '0e0e0e0e-0000-7000-8000-000000000196', 'c0c0c0c0-0000-7000-8000-000000000196', gen_random_uuid(), m::app.payment_method, a, t,
       '2099-03-15 18:00+00', gen_random_uuid(), gen_random_uuid()
from (values ('card', 7000, 500), ('cash', 4600, 0)) v (m, a, t);
-- the payments count once the order is a fact (a paid ticket of the POS source, what the push projects); until then they do not
select is((select card_fees from app.income_statement_days(:TA, array[:LOC]::uuid[], '2099-03-15', '2099-03-15')), 0::bigint, 'the payments of an order with no facts count for nothing');
insert into public.sale_ticket (tenant_id, location_id, source_id, external_id, batch_id, business_date, subtotal, discount, tax, tip, total, status)
select :TA, :LOC, x.source_id, '0e0e0e0e-0000-7000-8000-000000000196', x.batch_id, '2099-03-15', 10000, 0, 1600, 500, 11600, 'paid'
from app.pos_sales_batch(:TA, :LOC, '2099-03-15') x;
select is((select card_fees from app.income_statement_days(:TA, array[:LOC]::uuid[], '2099-03-15', '2099-03-15')), 305::bigint, 'the card fee rounds half up');
select is((select tips from app.income_statement_days(:TA, array[:LOC]::uuid[], '2099-03-15', '2099-03-15')), 500::bigint, 'tips are a memo line');

-- the internal function is the database's; the read is for an account session only
select ok(not has_function_privilege('authenticated', 'app.income_statement_days(uuid, uuid[], date, date)', 'execute'), 'the days are not for clients');
select ok(not has_function_privilege('service_role', 'app.income_statement_days(uuid, uuid[], date, date)', 'execute'), 'nor for the service role');
select ok(not has_function_privilege('authenticated', 'app.income_statement_gaps(uuid, uuid[], date, date)', 'execute'), 'nor what is missing from them');
select ok(has_function_privilege('authenticated', 'app.read_income_statement(date, date, uuid, text)', 'execute'), 'the read is for authenticated');
select ok(not has_function_privilege('anon', 'app.read_income_statement(date, date, uuid, text)', 'execute'), 'not for anon');

-- TM-1356: waste is part of the cost of sales: gross and net profit fall by exactly it, at every granularity. A voided dish that was
-- cooked (sale, its return, then waste) is in waste_value only, never also in cost_of_goods; a sold dish is in cost_of_goods only.
\set ING '''1a1a1a1a-0000-7000-8000-000000000196'''
\set USER '''05e5e5e5-0000-7000-8000-000000000196'''
insert into public.app_user (id, name) values (:USER, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :USER, 'owner', null, true);
insert into public.ingredient (id, tenant_id, name, base_unit) values (:ING, :TA, 'Maiz', 'g');
insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at, business_date,
                                   source_type, source_id, source_line_id)
select :TA, :LOC, :ING, k::app.stock_movement_kind, q, 10, (q * 1000)::bigint, '2099-03-15 18:00+00', '2099-03-15', s,
       case when s = 'order_line' then '0e0e0e0e-0000-7000-8000-000000000196'::uuid else gen_random_uuid() end,
       case when s = 'order_line' then l::uuid end
from (values ('sale', -3, 'order_line', '11111111-0000-7000-8000-000000000196'),
             ('sale_return', 3, 'order_line', '11111111-0000-7000-8000-000000000196'),
             ('waste', -3, 'waste', null),
             ('sale', -1.5, 'order_line', '22222222-0000-7000-8000-000000000196'),
             ('waste', -0.9, 'waste', null)) v (k, q, s, l);

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('tenant_id', :TA, 'app_user_id', :USER, 'app_role', 'owner',
                                                          'session', 'account', 'location_ids', null)::text, true);
-- net sales 10000; cost 1500; waste 3000 + 900 = 3900; gross 4600; card fee 305; net 4295
select is((select concat_ws('/', l ->> 'net_sales', l ->> 'cost_of_goods', l ->> 'waste_value', l ->> 'gross_profit', l ->> 'net_profit',
                            l ->> 'net_margin_pct')
           from (select app.read_income_statement('2099-03-15', '2099-03-15', :LOC, g) -> 'total' -> 'lines' as l) x),
          '10000/1500/3900/4600/4295/42.9500', 'waste comes off the profit: ' || g)
from unnest(array['day', 'week', 'month', 'total']) g;
select is((select p -> 'lines' ->> 'net_profit' from jsonb_array_elements(
             app.read_income_statement('2099-03-09', '2099-03-22', :LOC, g) -> 'periods') p where p -> 'lines' ->> 'waste_value' <> '0'),
          '4295', 'and in its own period: ' || g)
from unnest(array['day', 'week']) g;
reset role;

-- TM-1375: what a count finds missing comes off the profit, in its own line; a count that finds more gives it back. Only
-- 'count_adjustment' counts ('manual_adjustment' is a correction or a restock), by the movement's own business day, and a movement
-- with no value counts 0. Waste is not counted again: it already left the expected stock.
\set LOC2 '''a2a2a2a2-0000-7000-8000-000000000196'''
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff) values (:TA, :LOC2, 'Norte', 'America/Mexico_City', '04:00');
insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at, business_date,
                                   source_type, source_id, source_line_id)
select :TA, l::uuid, :ING, k::app.stock_movement_kind, q, 10, v, d::timestamptz, d::date, 'stock_count', gen_random_uuid(), gen_random_uuid()
from (values (:LOC, 'count_adjustment', -1, 700::bigint, '2099-03-16'),     -- a surplus alone: 700 found
             (:LOC, 'count_adjustment', -1, -2000::bigint, '2099-03-15'),   -- a shortage, on the day of the waste
             (:LOC, 'count_adjustment', -1, null::bigint, '2099-03-15'),
             (:LOC, 'manual_adjustment', -1, -9999::bigint, '2099-03-15'),
             (:LOC2, 'count_adjustment', -1, -450::bigint, '2099-03-15')) x (l, k, q, v, d);
set local role authenticated;
select is((select concat_ws('/', l ->> 'waste_value', l ->> 'inventory_shortage', l ->> 'gross_profit', l ->> 'net_profit')
           from (select app.read_income_statement('2099-03-15', '2099-03-15', :LOC, g) -> 'total' -> 'lines' as l) x),
          '3900/2000/2600/2295', 'the shortage comes off the profit, waste once: ' || g)
from unnest(array['day', 'week', 'month', 'total']) g;
select is((select concat_ws('/', l ->> 'inventory_shortage', l ->> 'gross_profit', l ->> 'net_profit')
           from (select app.read_income_statement('2099-03-16', '2099-03-16', :LOC, 'total') -> 'total' -> 'lines' as l) x),
          '-700/700/700', 'a surplus gives profit back');
select is((select app.read_income_statement('2099-03-01', '2099-03-14', :LOC, 'total') -> 'total' -> 'lines' ->> 'inventory_shortage'),
          '0', 'a period without counts');
select is((select app.read_income_statement('2099-03-15', '2099-03-15', :LOC2, 'total') -> 'total' -> 'lines' ->> 'inventory_shortage'),
          '450', 'the other branch has its own');
select is((select app.read_income_statement('2099-03-15', '2099-03-16', null, 'total') -> 'total' -> 'lines' ->> 'inventory_shortage'),
          '1750', 'every branch adds up: 2000 - 700 + 450');
select ok((select bool_and((l ->> 'gross_profit')::bigint = (l ->> 'net_sales')::bigint - (l ->> 'cost_of_goods')::bigint
                              - (l ->> 'waste_value')::bigint - (l ->> 'inventory_shortage')::bigint
                           and (l ->> 'net_profit')::bigint = (l ->> 'gross_profit')::bigint - (l ->> 'expenses')::bigint
                              - (l ->> 'payroll')::bigint - (l ->> 'card_fees')::bigint)
           from (select app.read_income_statement('2099-03-01', '2099-03-31', null, g) as r) x,
                lateral jsonb_array_elements((x.r -> 'periods') || jsonb_build_array(x.r -> 'total')) p,
                lateral (select p -> 'lines' as l) y),
          'the lines add up to the net profit: ' || g)
from unnest(array['day', 'week', 'month', 'total']) g;
reset role;

-- TM-2233: since when there is data. Each location its first sale, or its first expense or payroll when it never sold; of several, the
-- last to start by the day asked for.
select ok(not has_function_privilege(r, 'app.first_data_on(uuid, uuid[], date)', 'execute'), 'the first day is not for ' || r)
from unnest(array['anon', 'authenticated', 'service_role']) r;
select is(app.first_data_on(:TA, array[:LOC, :LOC2]::uuid[], '2099-12-31'), '2099-03-15'::date, 'Norte has counts only, so it does not say when');
select is(app.first_data_on(:TA, array[:LOC2]::uuid[], '2099-12-31'), null, 'nothing recorded, no date');
insert into public.payroll_entry (tenant_id, location_id, period_start, period_end, amount)
values (:TA, :LOC2, '2099-03-20', '2099-03-26', 100), (:TA, :LOC, '2099-03-01', '2099-03-31', 100);
select is(app.first_data_on(:TA, array[:LOC]::uuid[], '2099-12-31'), '2099-03-15'::date, 'where there are sales the payroll does not say it');
select is(app.first_data_on(:TA, array[:LOC, :LOC2]::uuid[], '2099-12-31'), '2099-03-20'::date, 'the one that started last');
select is(app.first_data_on(:TA, array[:LOC, :LOC2]::uuid[], '2099-03-19'), '2099-03-15'::date, 'one not open yet does not count');
select is(app.first_data_on(gen_random_uuid(), array[:LOC, :LOC2]::uuid[], '2099-12-31'), null, 'never of another restaurant');
set local role authenticated;
select is((select r ->> 'data_since' from (select app.read_income_statement('2099-04-01', '2099-04-30', null, g) as r) x), '2099-03-20',
          'the statement says it: ' || g)
from unnest(array['day', 'week', 'month', 'total']) g;
reset role;

select * from finish();
rollback;
