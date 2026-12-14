-- TM-196: the day-by-day lines of the income statement (migrations/20261214200000_income_statement_api.sql). A tenant of this test's own; rolled back.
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
select is((select sum(net_sales + cost_of_goods + expenses + payroll + card_fees + tips + discounts + waste_value)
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
select ok(has_function_privilege('authenticated', 'app.read_income_statement(date, date, uuid, text)', 'execute'), 'the read is for authenticated');
select ok(not has_function_privilege('anon', 'app.read_income_statement(date, date, uuid, text)', 'execute'), 'not for anon');

select * from finish();
rollback;
