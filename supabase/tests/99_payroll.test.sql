-- TM-195: payroll over the days of its period (migrations/20261214180000_payroll_api.sql). A tenant of this test's own; rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000195'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000000195'''

insert into public.tenant (id, name) values (:TA, 'Taquería de la nómina');
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff)
values (:TA, :LOC, 'Centro', 'America/Mexico_City', '04:00');

create function pg_temp.pay(p_amount bigint, p_start date, p_end date, p_area text default null) returns void language sql as $$
  insert into public.payroll_entry (tenant_id, location_id, period_start, period_end, amount, area)
  values ('aaaaaaaa-0000-7000-8000-000000000195', 'a1a1a1a1-0000-7000-8000-000000000195', p_start, p_end, p_amount, p_area) $$;
-- sum, number of days, smallest and largest day amount, in a range
create function pg_temp.px(p_from date, p_to date) returns text language sql as $$
  select coalesce(sum(amount), 0) || '/' || count(*) || '/' || coalesce(min(amount), 0) || '/' || coalesce(max(amount), 0)
  from app.daily_payroll('aaaaaaaa-0000-7000-8000-000000000195', 'a1a1a1a1-0000-7000-8000-000000000195', p_from, p_to)
$$;

-- a week with nothing closed: 7 days, the leftover on Sunday
select pg_temp.pay(7000003, '2026-12-07', '2026-12-13');
select is(pg_temp.px('2026-12-07', '2026-12-13'), '7000003/7/1000000/1000003', 'a weekly payroll adds up exactly over its 7 days');
select is(pg_temp.px('2026-12-09', '2026-12-10'), '2000000/2/1000000/1000000', 'a range inside the week asks for only its days');
select is(pg_temp.px('2026-12-14', '2026-12-31'), '0/0/0/0', 'outside the period there is nothing');
delete from public.payroll_entry where tenant_id = :TA;

-- Monday closed: 6 open days, Monday gets 0
update public.location set closed_weekdays = '{1}' where id = :LOC;
select pg_temp.pay(7000003, '2026-12-07', '2026-12-13');
select is(pg_temp.px('2026-12-07', '2026-12-13'), '7000003/6/1166667/1166668', 'Monday closed: 6 days, the total is exact');
select is((select count(*) from app.daily_payroll(:TA, :LOC, '2026-12-07', '2026-12-13') where day = '2026-12-07'), 0::bigint, 'a closed Monday has no row');
delete from public.payroll_entry where tenant_id = :TA;
update public.location set closed_weekdays = '{}' where id = :LOC;

-- two areas the same week add up, a fortnight across a month boundary is split by the range asked
select pg_temp.pay(700000, '2026-12-07', '2026-12-13', 'kitchen');
select pg_temp.pay(1400000, '2026-12-07', '2026-12-13', 'floor');
select is(pg_temp.px('2026-12-07', '2026-12-13'), '2100000/7/300000/300000', 'two areas of one week add up per day');
select pg_temp.pay(1400000, '2026-12-24', '2027-01-06');
select is(pg_temp.px('2026-12-24', '2026-12-31'), '800000/8/100000/100000', 'December gets its 8 days of the fortnight');
select is(pg_temp.px('2027-01-01', '2027-01-31'), '600000/6/100000/100000', 'January gets the other 6');

-- the helpers are the database's: no client role runs them
select ok(not has_function_privilege('authenticated', 'app.daily_payroll(uuid, uuid, date, date)', 'execute'), 'daily_payroll is not for clients');
select ok(not has_function_privilege('anon', 'app.daily_payroll(uuid, uuid, date, date)', 'execute'), 'nor for anon');
select ok(not has_function_privilege('service_role', 'app.daily_payroll(uuid, uuid, date, date)', 'execute'), 'nor for the service role');
select ok(not has_function_privilege('authenticated', 'app.payroll_check_period(uuid, uuid, date, date, text, uuid)', 'execute'), 'the overlap check is internal');

-- the sentence that names an entry by its dates
select is(app.payroll_dates_es('2026-12-01', '2026-12-07'), 'del 1 al 7 de diciembre', 'one month');
select is(app.payroll_dates_es('2026-11-28', '2026-12-03'), 'del 28 de noviembre al 3 de diciembre', 'two months');
select is(app.payroll_dates_es('2026-12-28', '2027-01-03'), 'del 28 de diciembre de 2026 al 3 de enero de 2027', 'two years');

select * from finish();
rollback;
