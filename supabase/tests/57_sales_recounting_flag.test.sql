-- TM-394. Layer: the sales readers add a `recounting` flag naming the days being re-counted after a
-- move of a location's Tamal start date (supabase/migrations/20261210090000_sales_recounting_flag.sql),
-- after the `missing_days` flag TM-314 already gives them. On the seed (El Güero, SR sales every day to
-- 2026-10-11, today 2026-10-12): the Spanish days, every period reader, the readers that must not
-- flag, who sees the flag, and no flag once the re-count is done.
begin;
select * from no_plan();

\set CENTRO '705e8e51-376b-5785-adbb-405eff4e2a22'
\set POLANCO 'fdda5e3b-6bcd-5c48-a6de-f524be37463e'
\set TENANT '03299e41-28bd-5779-bcc6-0e5e76580fad'
\set TAIL ' por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.'

-- Runs an RPC expression as a member with the given claims and business date.
create function pg_temp.rpc(claims text, expr text, today text default '2026-10-12') returns jsonb
language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  perform set_config('app.today', today, true);
  execute 'select ' || expr into r;
  reset role;
  return r;
end $$;

-- The messages of an answer's `recounting` flags, in order.
create function pg_temp.recounting(answer jsonb) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(x ->> 'message' order by n), '[]')
  from jsonb_array_elements(answer -> 'flags') with ordinality as f(x, n)
  where x ->> 'code' = 'recounting'
$$;

\set OWNER '''{"app_role":"owner","session":"account","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":null}'''
\set POLANCO_MGR '''{"app_role":"manager","session":"account","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":["fdda5e3b-6bcd-5c48-a6de-f524be37463e"]}'''
\set OTHER_TENANT '''{"app_role":"owner","session":"account","tenant_id":"5d0c1f4e-0000-4000-8000-000000000001","location_ids":null}'''

-- The days in Spanish, as tamal_contracts.sales_review.days_es words them -------------------------
select is(app.fmt_days_es('2026-12-01', '2026-12-01'), 'del 1 de diciembre', 'one day');
select is(app.fmt_days_es('2026-12-01', '2026-12-03'), 'del 1 al 3 de diciembre', 'days of one month');
select is(app.fmt_days_es('2026-11-28', '2026-12-03'), 'del 28 de noviembre al 3 de diciembre', 'two months');
select is(app.fmt_days_es('2026-12-30', '2027-01-02'), 'del 30 de diciembre de 2026 al 2 de enero de 2027',
          'two years: each day says its year');
select ok(has_function_privilege('authenticated', 'app.sales_recounting_flag(uuid[], date, date)', 'execute')
          and not has_function_privilege('anon', 'app.sales_recounting_flag(uuid[], date, date)', 'execute')
          and not has_function_privilege('anon', 'app.fmt_days_es(date, date)', 'execute'),
          'the readers (authenticated) run the helpers; anon does not');

-- TM-421 (#407): the flag names only the days that have POS orders. Both locations get one order on
-- every day of Sep 1 - Oct 12, so every case below stands as before; the last section takes some away.
insert into public.pos_order (tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at)
select :'TENANT', l.id, d::date, 'R-' || to_char(d, 'MMDD'), 'dine_in', now(), gen_random_uuid(),
       gen_random_uuid(), gen_random_uuid(), now()
from (values (:'CENTRO'::uuid), (:'POLANCO'::uuid)) l(id), generate_series('2026-09-01'::date, '2026-10-12', '1 day') d;

insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
values (:'TENANT', :'CENTRO', '2026-10-10', '2026-10-10');

-- Every period reader -----------------------------------------------------------------------------
\set DAYS '''{"from":"2026-10-09","to":"2026-10-10"}'''
\set ONE_LOC '''["Estoy recalculando las ventas del 10 de octubre por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar."]'''
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :DAYS, :'CENTRO'))),
          :ONE_LOC::jsonb, 'get_sales_summary names the day being re-counted');
select is((pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :DAYS, :'CENTRO')) -> 'flags') -> 0 ->> 'code',
          'missing_days', 'after the missing_days flag, which still says how many days are missing');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L)', :DAYS))),
          jsonb_build_array('Estoy recalculando las ventas de Centro del 10 de octubre' || :'TAIL'),
          'an answer over several locations names the one being re-counted');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_top_dishes(%L, %L, location_id => %L)', :DAYS, 'units', :'CENTRO'))),
          :ONE_LOC::jsonb, 'get_top_dishes');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_breakdown(%L, %L, %L)', :DAYS, 'category', :'CENTRO'))),
          :ONE_LOC::jsonb, 'get_sales_breakdown');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_cancellations(%L, %L, %L)', :DAYS, 'cancellations', :'CENTRO'))),
          :ONE_LOC::jsonb, 'get_cancellations');
-- The cost readers need the backend's cost job's snapshots, as 75_rpcs_rest7.test.sql computes them.
select ok(app.compute_dish_costs(:'TENANT', '2026-10-01', '2026-10-12') > 0, 'dish cost snapshots computed');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_food_cost_pct(%L, %L)', :DAYS, :'CENTRO'))),
          :ONE_LOC::jsonb, 'get_food_cost_pct');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_menu_engineering(%L, %L)', :DAYS, :'CENTRO'))),
          :ONE_LOC::jsonb, 'get_menu_engineering');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO'))),
          :ONE_LOC::jsonb, 'get_data_status, over its last 30 days');

-- compare_locations: every location being re-counted is named with its own days, one with a figure
-- (Polanco, part of the period) and one with none (Centro, also in recounting_locations).
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L)', 'net_sales', :DAYS))),
          jsonb_build_array('Estoy recalculando las ventas de Centro del 10 de octubre' || :'TAIL'),
          'compare_locations names the location and its day');
insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
values (:'TENANT', :'POLANCO', '2026-10-04', '2026-10-06');
create temp table two_locs as
  select pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L)', 'net_sales', '{"from":"2026-10-06","to":"2026-10-10"}')) as r;
select is((select pg_temp.recounting(r) from two_locs),
          jsonb_build_array('Estoy recalculando las ventas de Centro del 10 de octubre, de Polanco del 6 de octubre' || :'TAIL'),
          'two locations: each with its own days, not one span over both');
select is((select jsonb_array_length(r #> '{data,rows}') from two_locs), 2, 'both still have a figure');
delete from public.pos_sales_cutover_pending where tenant_id = :'TENANT' and location_id = :'POLANCO';
select ok(pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L)', 'net_sales', '{"from":"2026-10-10","to":"2026-10-10"}')) -> 'flags'
          @> jsonb_build_array(app.flag('recounting_locations', 'Estoy recalculando las ventas de: Centro.'),
                               app.flag('recounting', 'Estoy recalculando las ventas de Centro del 10 de octubre' || :'TAIL')),
          'a location with no figure keeps its recounting_locations line and gets its days');

-- compare_periods: each period's days, once when both give the same line.
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.compare_periods(%L, %L, %L, %L)', 'net_sales',
            :DAYS, '{"from":"2026-10-02","to":"2026-10-03"}', :'CENTRO'))),
          :ONE_LOC::jsonb, 'compare_periods names the day in period_a');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.compare_periods(%L, %L, %L, %L)', 'net_sales',
            :DAYS, :DAYS, :'CENTRO'))),
          :ONE_LOC::jsonb, 'the same line for both periods is said once');

-- Readers that are not about sales days never say it ------------------------------------------------
update public.pos_sales_cutover_pending set from_date = '2026-09-01', to_date = '2026-10-12'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_dish_margin(%L, %L)', 'tacos al pastor', :'CENTRO'))),
          '[]', 'get_dish_margin (a cost date, not sales days)');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_cost_alerts(%L, %L)', '"last_30d"', :'CENTRO'))),
          '[]', 'get_cost_alerts (a price window, not sales days)');

-- Two periods with days being re-counted: a line each, with its own days.
update public.pos_sales_cutover_pending set from_date = '2026-09-01', to_date = '2026-10-05'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.compare_periods(%L, %L, %L, %L)', 'net_sales',
            '{"from":"2026-10-03","to":"2026-10-11"}', '{"from":"2026-08-28","to":"2026-09-02"}', :'CENTRO'))),
          jsonb_build_array('Estoy recalculando las ventas del 3 al 5 de octubre' || :'TAIL',
                            'Estoy recalculando las ventas del 1 al 2 de septiembre' || :'TAIL'),
          'compare_periods says each period''s days');
update public.pos_sales_cutover_pending set from_date = '2026-09-30', to_date = '2026-10-10'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-09-28","to":"2026-10-11"}', :'CENTRO'))),
          jsonb_build_array('Estoy recalculando las ventas del 30 de septiembre al 10 de octubre' || :'TAIL'),
          'only the days of the period, across two months');

-- Never past business today (a move from or to no date re-counts up to business tomorrow).
update public.pos_sales_cutover_pending set from_date = '2026-10-10', to_date = '2026-10-13'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.rpc(:OWNER, format('app.sales_recounting_flag(array[%L]::uuid[], %L, %L)', :'CENTRO', '2026-10-01', '2026-10-31')),
          jsonb_build_array(app.flag('recounting', 'Estoy recalculando las ventas del 10 al 12 de octubre' || :'TAIL')),
          'the days end at business today');
select is(pg_temp.rpc(:OWNER, format('app.sales_recounting_flag(array[%L]::uuid[], %L, %L)', :'CENTRO', '2026-10-13', '2026-10-31')),
          '[]', 'only days after today: no flag');
update public.pos_sales_cutover_pending set from_date = '2026-09-30', to_date = '2026-10-10'
where tenant_id = :'TENANT' and location_id = :'CENTRO';

-- Who sees it ----------------------------------------------------------------------------------------
select is(pg_temp.recounting(pg_temp.rpc(:POLANCO_MGR, format('api.get_sales_summary(%L)', :DAYS))),
          '[]', 'a member who cannot see Centro is not told about it');
select is(pg_temp.rpc(:POLANCO_MGR, format('app.sales_recounting_flag(array[%L, %L]::uuid[], %L, %L)',
            :'CENTRO', :'POLANCO', '2026-10-01', '2026-10-31')),
          '[]', 'nor when they pass Centro''s id to the helper themselves');
select is(pg_temp.rpc(:OTHER_TENANT, format('app.sales_recounting_flag(array[%L, %L]::uuid[], %L, %L)',
            :'CENTRO', :'POLANCO', '2026-10-01', '2026-10-31')),
          '[]', 'another tenant passing El Güero''s location ids gets nothing');

-- TM-403: get_sales_summary also names the days of the PREVIOUS period being re-counted ------------
\set PRIOR_TAIL ' por el cambio de fecha de inicio de Tamal; la comparación puede cambiar.'
\set CUR '''{"from":"2026-10-07","to":"2026-10-09"}'''
-- Only the previous period (Oct 4-6) has days being re-counted: the current one is complete, so the
-- owner reads previous_partial and which days, not only that the comparison is approximate.
update public.pos_sales_cutover_pending set from_date = '2026-10-04', to_date = '2026-10-05'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
create temp table prior_only as
  select pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :CUR, :'CENTRO')) as r;
select is((select jsonb_agg(f ->> 'code') from prior_only, jsonb_array_elements(r -> 'flags') f),
          '["previous_partial", "recounting"]'::jsonb,
          'previous period re-counted, current complete: previous_partial then recounting, no missing_days');
select is((select r -> 'flags' -> 1 ->> 'message' from prior_only),
          'En el periodo anterior estoy recalculando las ventas del 4 al 5 de octubre' || :'PRIOR_TAIL',
          'the line says it is the previous period and which days');
-- Both periods: the current period's line keeps its own words and comes last.
update public.pos_sales_cutover_pending set from_date = '2026-10-05', to_date = '2026-10-08'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :CUR, :'CENTRO'))),
          jsonb_build_array('En el periodo anterior estoy recalculando las ventas del 5 al 6 de octubre' || :'PRIOR_TAIL',
                            'Estoy recalculando las ventas del 7 al 8 de octubre' || :'TAIL'),
          'both periods: one line each, with its own days');
-- Several locations: the previous period's line names each location.
insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
values (:'TENANT', :'POLANCO', '2026-10-04', '2026-10-04');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L)', :CUR)))
            -> 0 #>> '{}',
          'En el periodo anterior estoy recalculando las ventas de Centro del 5 al 6 de octubre, de Polanco del 4 de octubre'
            || :'PRIOR_TAIL',
          'several locations: each named with its own days in the previous period');
delete from public.pos_sales_cutover_pending where tenant_id = :'TENANT' and location_id = :'POLANCO';
-- A previous period with no re-count says nothing new (the current one's line is unchanged).
update public.pos_sales_cutover_pending set from_date = '2026-10-08', to_date = '2026-10-08'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :CUR, :'CENTRO'))),
          jsonb_build_array('Estoy recalculando las ventas del 8 de octubre' || :'TAIL'),
          'only the current period re-counted: no previous-period line');
-- A caller who cannot see the location is not told about its days.
update public.pos_sales_cutover_pending set from_date = '2026-10-04', to_date = '2026-10-05'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.recounting(pg_temp.rpc(:POLANCO_MGR, format('api.get_sales_summary(%L)', :CUR))),
          '[]', 'a member who cannot see Centro gets no previous-period line either');
-- TM-421 (#421): the previous-period helper itself, called directly with Centro's id.
select is(pg_temp.rpc(:OWNER, format('app.sales_recounting_prior_flag(array[%L]::uuid[], %L, %L)',
            :'CENTRO', '2026-10-01', '2026-10-31')),
          jsonb_build_array(app.flag('recounting',
            'En el periodo anterior estoy recalculando las ventas del 4 al 5 de octubre' || :'PRIOR_TAIL')),
          'control: the owner gets the previous-period line from the helper');
select is(pg_temp.rpc(:POLANCO_MGR, format('app.sales_recounting_prior_flag(array[%L, %L]::uuid[], %L, %L)',
            :'CENTRO', :'POLANCO', '2026-10-01', '2026-10-31')),
          '[]', 'a manager who cannot see Centro passing its id to the previous-period helper gets nothing');
select is(pg_temp.rpc(:OTHER_TENANT, format('app.sales_recounting_prior_flag(array[%L, %L]::uuid[], %L, %L)',
            :'CENTRO', :'POLANCO', '2026-10-01', '2026-10-31')),
          '[]', 'another tenant passing El Güero''s location ids to the previous-period helper gets nothing');

-- TM-421 (#407): only days with POS orders are named ------------------------------------------------
-- Centro re-counts Oct 5-10 but sold on the tablets only from Oct 8: the first days are not named.
update public.pos_sales_cutover_pending set from_date = '2026-10-05', to_date = '2026-10-10'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
delete from public.pos_order
where tenant_id = :'TENANT' and location_id = :'CENTRO' and business_date between '2026-10-05' and '2026-10-07';
\set WIDE '''{"from":"2026-10-04","to":"2026-10-11"}'''
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :WIDE, :'CENTRO'))),
          jsonb_build_array('Estoy recalculando las ventas del 8 al 10 de octubre' || :'TAIL'),
          'days before the first POS order are not named');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO'))),
          jsonb_build_array('Estoy recalculando las ventas del 8 al 10 de octubre' || :'TAIL'),
          'nor in get_data_status');
-- No order on any pending day: no flag, but the days are still owed (missing_days says so).
delete from public.pos_order
where tenant_id = :'TENANT' and location_id = :'CENTRO' and business_date between '2026-10-08' and '2026-10-10';
create temp table no_orders as
  select pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :WIDE, :'CENTRO')) as r;
select is(pg_temp.recounting((select r from no_orders)), '[]', 'no POS order on any pending day: nothing to name');
select is((select r -> 'flags' -> 0 ->> 'message' from no_orders),
          'Faltan datos de 6 de 8 días del periodo.',
          'the pending days (Oct 5-10) still count as missing days');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO'))),
          '[]', 'get_data_status adds no flag either');
-- Several locations: Centro (no order on its pending days) is left out of the names, Polanco is named.
insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
values (:'TENANT', :'POLANCO', '2026-10-09', '2026-10-10');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L)', :WIDE))),
          jsonb_build_array('Estoy recalculando las ventas de Polanco del 9 al 10 de octubre' || :'TAIL'),
          'a location with no POS order on its pending days is not named');
delete from public.pos_sales_cutover_pending where tenant_id = :'TENANT' and location_id = :'POLANCO';

-- Once the re-count is done, no flag.
delete from public.pos_sales_cutover_pending where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :DAYS, :'CENTRO'))),
          '[]', 'no re-count, no flag');
select is(pg_temp.recounting(pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO'))),
          '[]', 'nor in get_data_status');

select * from finish();
rollback;
