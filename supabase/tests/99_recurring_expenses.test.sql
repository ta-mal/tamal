-- TM-194: fixed costs spread over days (migrations/20261214170000_recurring_expenses_api.sql). A tenant of this test's own; rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000194'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000000194'''

insert into public.tenant (id, name) values (:TA, 'Taquería de la renta');
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff)
values (:TA, :LOC, 'Centro', 'America/Mexico_City', '04:00');
select app.seed_expense_categories(:TA);
select set_config('t.cat', (select id::text from public.expense_category where tenant_id = :TA and name = 'Renta'), false);

create function pg_temp.rec(p_amount bigint, p_period text, p_start date, p_end date default null, p_proration text default 'open_days')
returns uuid language sql as $$
  insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, proration, starts_on, ends_on)
  values ('aaaaaaaa-0000-7000-8000-000000000194', 'a1a1a1a1-0000-7000-8000-000000000194', current_setting('t.cat')::uuid, 'x',
          p_amount, p_period::app.recurring_period, p_proration, p_start, p_end) returning id
$$;
create function pg_temp.clear() returns void language sql as $$ delete from public.recurring_expense $$;
-- sum, number of days, smallest and largest day amount, amount of the last day, in a range
create function pg_temp.fx(p_from date, p_to date) returns text language sql as $$
  select coalesce(sum(amount), 0) || '/' || count(*) || '/' || coalesce(min(amount), 0) || '/' || coalesce(max(amount), 0) || '/'
         || coalesce((select amount from app.daily_fixed_cost('aaaaaaaa-0000-7000-8000-000000000194', 'a1a1a1a1-0000-7000-8000-000000000194', p_from, p_to)
                      order by day desc limit 1), 0)
  from app.daily_fixed_cost('aaaaaaaa-0000-7000-8000-000000000194', 'a1a1a1a1-0000-7000-8000-000000000194', p_from, p_to)
$$;

-- a 30-day month, nothing closed
select pg_temp.rec(3000000, 'monthly', '2026-11-01');
select is(pg_temp.fx('2026-11-01', '2026-11-30'), '3000000/30/100000/100000/100000', '$30,000 in a 30-day month is $1,000 a day');
select is(pg_temp.fx('2026-11-10', '2026-11-12'), '300000/3/100000/100000/100000', 'a range inside the month asks for only its days');
select is(pg_temp.fx('2026-10-01', '2026-10-31'), '0/0/0/0/0', 'a month before the cost starts costs nothing');
select pg_temp.clear();

-- a 31-day month: the leftover goes to the last day
select pg_temp.rec(3000000, 'monthly', '2026-12-01');
select is(pg_temp.fx('2026-12-01', '2026-12-31'), '3000000/31/96774/96780/96780', 'a 31-day month adds up exactly: 96774 a day, 96780 on the 31st');
select is(pg_temp.fx('2026-12-31', '2027-01-01'), '193554/2/96774/96780/96774', 'the next month is its own period: 96774 on Jan 1');
select pg_temp.clear();

-- Monday closed: December 2026 has 27 open days
update public.location set closed_weekdays = '{1}' where tenant_id = :TA and id = :LOC;
select pg_temp.rec(3000000, 'monthly', '2026-12-01');
select is(pg_temp.fx('2026-12-01', '2026-12-31'), '3000000/27/111111/111114/111114', 'Monday closed: 27 days of 111111, 111114 on Dec 31');
select is((select count(*) from app.daily_fixed_cost(:TA, :LOC, '2026-12-01', '2026-12-31') where extract(isodow from day) = 1), 0::bigint, 'a closed Monday has no cost');
select pg_temp.clear();

-- calendar_days ignores the closed days
select pg_temp.rec(3000000, 'monthly', '2026-12-01', null, 'calendar_days');
select is(pg_temp.fx('2026-12-01', '2026-12-31'), '3000000/31/96774/96780/96780', 'calendar_days charges Mondays too');
select pg_temp.clear();

-- an end date mid-period charges only the covered days (10 of 27 open days: 3100000 x 8/27 would be partial; here nothing closed)
update public.location set closed_weekdays = '{}' where tenant_id = :TA and id = :LOC;
select pg_temp.rec(3100000, 'monthly', '2026-12-01', '2026-12-10');
select is(pg_temp.fx('2026-12-01', '2026-12-31'), '1000000/10/100000/100000/100000', 'ending on the 10th charges 10 of 31 days');
select pg_temp.clear();
-- starting mid-period too
select pg_temp.rec(3100000, 'monthly', '2026-12-22');
select is(pg_temp.fx('2026-12-01', '2026-12-31'), '1000000/10/100000/100000/100000', 'starting on the 22nd charges the last 10 of 31 days');
select pg_temp.clear();

-- a change on the 15th: two parts, each prorated; the month is the sum
select pg_temp.rec(3000000, 'monthly', '2026-12-01', '2026-12-14');
select pg_temp.rec(6200000, 'monthly', '2026-12-15');
select is((select sum(amount)::bigint from app.daily_fixed_cost(:TA, :LOC, '2026-12-01', '2026-12-14')), 1354839::bigint, 'part one: 14 of 31 days of 3,000,000');
select is((select sum(amount)::bigint from app.daily_fixed_cost(:TA, :LOC, '2026-12-15', '2026-12-31')), 3400000::bigint, 'part two: 17 of 31 days of 6,200,000');
select is((select sum(amount)::bigint from app.daily_fixed_cost(:TA, :LOC, '2026-12-01', '2026-12-31')), 4754839::bigint, 'the month is the sum of both parts');
select pg_temp.clear();

-- weekly: Monday to Sunday; the week of the start is cut
select pg_temp.rec(100000, 'weekly', '2026-12-01');
select is((select sum(amount)::bigint from app.daily_fixed_cost(:TA, :LOC, '2026-12-01', '2026-12-06')), 85714::bigint, 'the first, cut week charges 6/7');
select is(pg_temp.fx('2026-12-07', '2026-12-13'), '100000/7/14285/14290/14290', 'a full week adds up exactly, the leftover on Sunday');
select is(pg_temp.fx('2026-12-07', '2026-12-20'), '200000/14/14285/14290/14290', 'two weeks, each exact');
update public.location set closed_weekdays = '{1}' where tenant_id = :TA and id = :LOC;
select is(pg_temp.fx('2026-12-07', '2026-12-13'), '100000/6/16666/16670/16670', 'weekly with Monday closed: 6 days, the leftover on Sunday');
update public.location set closed_weekdays = '{}' where tenant_id = :TA and id = :LOC;
select pg_temp.clear();

-- biweekly: blocks of 14 days from starts_on
select pg_temp.rec(1000001, 'biweekly', '2026-12-01');
select is(pg_temp.fx('2026-12-01', '2026-12-14'), '1000001/14/71428/71437/71437', 'a 14-day block adds up exactly');
select is(pg_temp.fx('2026-12-01', '2026-12-28'), '2000002/28/71428/71437/71437', 'the second block counts from the first');
select is(pg_temp.fx('2026-12-10', '2026-12-17'), '571433/8/71428/71437/71428', 'a range cuts across two blocks');
select pg_temp.clear();

-- half a centavo goes up
select pg_temp.rec(7, 'biweekly', '2026-12-01', '2026-12-01');
select is(pg_temp.fx('2026-12-01', '2026-12-14'), '1/1/1/1/1', '7 x 1/14 = 0.5 rounds up to 1');
select pg_temp.clear();

-- a cost with a category per row: one row per day and category
select pg_temp.rec(3100000, 'monthly', '2026-12-01');
insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, starts_on)
select :TA, :LOC, id, 'Luz', 620000, 'monthly', '2026-12-01' from public.expense_category where tenant_id = :TA and name = 'Luz';
select is((select count(*) from app.daily_fixed_cost(:TA, :LOC, '2026-12-01', '2026-12-01')), 2::bigint, 'two categories the same day are two rows');
select is((select string_agg(amount::text, ',' order by amount) from app.daily_fixed_cost(:TA, :LOC, '2026-12-01', '2026-12-01')), '20000,100000', 'each with its own amount');
select pg_temp.clear();

-- nobody outside the database's own functions calls the spreading
select ok(not has_function_privilege('authenticated', 'app.daily_fixed_cost(uuid, uuid, date, date)', 'execute')
          and not has_function_privilege('service_role', 'app.daily_fixed_cost(uuid, uuid, date, date)', 'execute')
          and not has_function_privilege('authenticated', 'app.spread_over_days(uuid, uuid, bigint, date, date, date, date, text)', 'execute')
          and not has_function_privilege('anon', 'app.spread_over_days(uuid, uuid, bigint, date, date, date, date, text)', 'execute'),
          'a client cannot call the daily cost or the spreading');

select * from finish();
rollback;
