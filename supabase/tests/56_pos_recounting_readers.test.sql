-- TM-314 round 2. Layer: while a move of a location's Tamal start date is re-counted, the days of its
-- pending row (public.pos_sales_cutover_pending) count as not covered in every sales reader, so a
-- part-way day is never a full day (supabase/migrations/20261209200000_pos_cutover_batches.sql
-- section 7). Here, on the seed (El Güero, SR sales every day to 2026-10-11, today 2026-10-12):
-- the tenant-checked helper, app.sales_totals through get_sales_summary (exact totals for the
-- covered days, the pending day in missing_days), the readers' no_data and per-location answers,
-- get_data_status, and the day counting again once the row is gone.
begin;
select * from no_plan();

\set CENTRO '705e8e51-376b-5785-adbb-405eff4e2a22'
\set POLANCO 'fdda5e3b-6bcd-5c48-a6de-f524be37463e'
-- TM-394 (20261210090000_sales_recounting_flag.sql): the `recounting` flag after missing_days.
\set RECOUNT_ES '''Estoy recalculando las ventas del 10 de octubre por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.'''
\set TENANT '03299e41-28bd-5779-bcc6-0e5e76580fad'
\set RECOUNTING '''the period''''s sales are being re-counted'''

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

-- The (location, day) pairs the helper answers for a member.
create function pg_temp.recounting(claims text, locs uuid[]) returns bigint
language plpgsql as $$
declare n bigint;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  select count(*) into n from app.sales_recounting_days(locs, '2026-10-01', '2026-10-31');
  reset role;
  return n;
end $$;

\set OWNER '''{"app_role":"owner","session":"account","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":null}'''
\set POLANCO_MGR '''{"app_role":"manager","session":"account","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":["fdda5e3b-6bcd-5c48-a6de-f524be37463e"]}'''
\set OTHER_TENANT '''{"app_role":"owner","session":"account","tenant_id":"5d0c1f4e-0000-4000-8000-000000000001","location_ids":null}'''

create temp table day_sales as
  select business_date, net_sales, tickets from app.v_daily_sales
  where location_id = :'CENTRO' and business_date between '2026-10-09' and '2026-10-10';
grant select on day_sales to authenticated;

-- The helper: a definer that checks the tenant and the locations itself ------------------------------
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
           where oid = 'app.sales_recounting_days(uuid[], date, date)'::regprocedure),
          'the helper is SECURITY DEFINER with an empty search_path');
select ok(has_function_privilege('authenticated', 'app.sales_recounting_days(uuid[], date, date)', 'execute')
          and not has_function_privilege('anon', 'app.sales_recounting_days(uuid[], date, date)', 'execute')
          and not has_function_privilege('public', 'app.sales_recounting_days(uuid[], date, date)', 'execute'),
          'the readers (authenticated, no service role) may run it; anon and public may not');

-- TM-421 (#407): the `recounting` flag names only days that have POS orders; both locations have one
-- on every day of Oct 1-12.
insert into public.pos_order (tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at)
select :'TENANT', l.id, d::date, 'R-' || to_char(d, 'MMDD'), 'dine_in', now(), gen_random_uuid(),
       gen_random_uuid(), gen_random_uuid(), now()
from (values (:'CENTRO'::uuid), (:'POLANCO'::uuid)) l(id), generate_series('2026-10-01'::date, '2026-10-12', '1 day') d;

insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
values (:'TENANT', :'CENTRO', '2026-10-10', '2026-10-10');

select is(pg_temp.recounting(:OWNER, array[:'CENTRO', :'POLANCO']::uuid[]), 1::bigint,
          'the owner sees the one day Centro is re-counting');
select is(pg_temp.recounting(:OTHER_TENANT, array[:'CENTRO', :'POLANCO']::uuid[]), 0::bigint,
          'another tenant passing El Güero''s location ids gets nothing');
select is(pg_temp.recounting(:POLANCO_MGR, array[:'CENTRO']::uuid[]), 0::bigint,
          'a member who cannot see Centro gets nothing for it');

-- get_sales_summary: exact totals for the covered day, the pending day missing ----------------------
create temp table summary as
  select pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-10-09","to":"2026-10-10"}', :'CENTRO')) as r;
select is((select r #>> '{data,net_sales,raw}' from summary),
          (select net_sales::text from day_sales where business_date = '2026-10-09'),
          'net sales are exactly the covered day''s: the part-way day is left out');
select is((select (r #>> '{data,tickets}')::bigint from summary),
          (select tickets from day_sales where business_date = '2026-10-09'),
          'tickets are exactly the covered day''s');
select is((select r -> 'flags' from summary),
          jsonb_build_array(app.flag('missing_days', 'Faltan datos de 1 de 2 días del periodo.'),
                            app.flag('recounting', :RECOUNT_ES)),
          'the day being re-counted is a missing day, and since TM-394 it is named');
select is((select r #>> '{meta,coverage_pct}' from summary), '50', 'and coverage says so');

select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-10-10","to":"2026-10-10"}', :'CENTRO')) -> 'error',
          jsonb_build_object('code', 'no_data', 'message', :RECOUNTING),
          'a period with only days being re-counted: no_data, saying they are being re-counted');
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-10-10","to":"2026-10-10"}', :'POLANCO')) -> 'flags',
          '[]', 'another location of the tenant is not affected');

-- the other readers -------------------------------------------------------------------------------
select is(pg_temp.rpc(:OWNER, format('api.compare_periods(%L, %L, %L, %L)', 'net_sales',
            '{"from":"2026-10-09","to":"2026-10-10"}', '{"from":"2026-10-02","to":"2026-10-03"}', :'CENTRO')) -> 'flags',
          jsonb_build_array(app.flag('missing_days', 'Faltan datos de algunos días: la comparación es aproximada.'),
                            app.flag('recounting', :RECOUNT_ES)),
          'compare_periods flags it without calling the day one with no data');
select is(pg_temp.rpc(:OWNER, format('api.compare_periods(%L, %L, %L, %L)', 'net_sales',
            '{"from":"2026-10-10","to":"2026-10-10"}', '{"from":"2026-10-03","to":"2026-10-03"}', :'CENTRO')) -> 'error',
          jsonb_build_object('code', 'no_data', 'message', :RECOUNTING),
          'compare_periods: a period being re-counted is no_data, saying why');
create temp table by_location as
  select pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L)', 'net_sales', '{"from":"2026-10-10","to":"2026-10-10"}')) as r;
select is((select jsonb_agg(x ->> 'name') from by_location, jsonb_array_elements(r #> '{data,rows}') x),
          '["Polanco"]', 'compare_locations ranks only the location whose day is not being re-counted');
select is((select r -> 'flags' from by_location),
          jsonb_build_array(app.flag('recounting_locations', 'Estoy recalculando las ventas de: Centro.'),
                            app.flag('missing_days', 'Faltan datos de 1 de 2 días del periodo.'),
                            app.flag('recounting', 'Estoy recalculando las ventas de Centro del 10 de octubre por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.')),
          'and says Centro is being re-counted, not that it has no data (since TM-394 with its days)');
select is(pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L, %L)', 'net_sales', '{"from":"2026-10-10","to":"2026-10-10"}',
            array[:'CENTRO']::uuid[])) -> 'error',
          jsonb_build_object('code', 'no_data', 'message', :RECOUNTING),
          'compare_locations of only Centro: no_data, saying why');
select is(pg_temp.rpc(:OWNER, format('api.get_cancellations(%L, %L, %L)', '{"from":"2026-10-10","to":"2026-10-10"}', 'cancellations', :'CENTRO')) -> 'error',
          jsonb_build_object('code', 'no_data', 'message', :RECOUNTING),
          'get_cancellations: no_data, saying why');
select ok(pg_temp.rpc(:OWNER, format('api.get_top_dishes(%L, %L, location_id => %L)', '{"from":"2026-10-09","to":"2026-10-10"}', 'units', :'CENTRO')) -> 'flags'
          @> jsonb_build_array(app.flag('missing_days', 'Faltan datos de 1 de 2 días del periodo.')),
          'get_top_dishes flags the day');
select ok(pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO')) #> '{data,missing_business_days}' ? '2026-10-10',
          'get_data_status lists the day as missing');

-- A closed weekday with sales, being re-counted, is owed: its sales are left out, so it is flagged.
update public.location set closed_weekdays = '{6}' where id = :'CENTRO';  -- 2026-10-10 is a Saturday
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-10-09","to":"2026-10-10"}', :'CENTRO')) -> 'flags',
          jsonb_build_array(app.flag('missing_days', 'Faltan datos de 1 de 2 días del periodo.'),
                            app.flag('recounting', :RECOUNT_ES)),
          'a closed day being re-counted is flagged, not dropped silently');
update public.location set closed_weekdays = '{}' where id = :'CENTRO';

-- Once the re-count is done, the day counts again.
delete from public.pos_sales_cutover_pending where tenant_id = :'TENANT' and location_id = :'CENTRO';
create temp table after_done as
  select pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-10-09","to":"2026-10-10"}', :'CENTRO')) as r;
select is((select r #>> '{data,net_sales,raw}' from after_done),
          (select sum(net_sales)::text from day_sales), 'net sales are both days again');
select is((select r -> 'flags' from after_done), '[]', 'and nothing is missing');
select is((select r #>> '{meta,coverage_pct}' from after_done), '100', 'full coverage');
select ok(not (pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO')) #> '{data,missing_business_days}' ? '2026-10-10'),
          'get_data_status no longer lists it');

-- TM-421 follow-up: the POS-days helper is as tight as its sibling -------------------------------------
select ok(has_function_privilege('authenticated', 'app.sales_recounting_pos_days(uuid[], date, date)', 'execute')
          and not has_function_privilege('anon', 'app.sales_recounting_pos_days(uuid[], date, date)', 'execute')
          and not has_function_privilege('public', 'app.sales_recounting_pos_days(uuid[], date, date)', 'execute'),
          'pos_days: authenticated may run it; anon and public may not');
select ok(has_function_privilege('authenticated', 'app.sales_recounting_live_days(uuid[], date, date)', 'execute')
          and not has_function_privilege('anon', 'app.sales_recounting_live_days(uuid[], date, date)', 'execute')
          and not has_function_privilege('public', 'app.sales_recounting_live_days(uuid[], date, date)', 'execute')
          and has_function_privilege('authenticated', 'app.sales_recounting_status_flag(uuid[], date, date)', 'execute')
          and not has_function_privilege('anon', 'app.sales_recounting_status_flag(uuid[], date, date)', 'execute')
          and not has_function_privilege('public', 'app.sales_recounting_status_flag(uuid[], date, date)', 'execute'),
          'live_days and status_flag: authenticated may run them; anon and public may not');

insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
values (:'TENANT', :'CENTRO', '2026-10-10', '2026-10-10');
create function pg_temp.days_of(claims text, fn text, locs uuid[]) returns bigint
language plpgsql as $$
declare n bigint;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  execute format('select count(*) from %s($1, ''2026-10-01'', ''2026-10-31'')', fn) into n using locs;
  reset role;
  return n;
end $$;
select is(pg_temp.days_of(:OWNER, 'app.sales_recounting_pos_days', array[:'CENTRO', :'POLANCO']::uuid[]), 1::bigint,
          'pos_days: the owner sees the one pending day with orders');
select is(pg_temp.days_of(:OTHER_TENANT, 'app.sales_recounting_pos_days', array[:'CENTRO', :'POLANCO']::uuid[]), 0::bigint,
          'pos_days: another tenant passing El Güero''s location ids gets no rows');
select is(pg_temp.days_of(:OTHER_TENANT, 'app.sales_recounting_live_days', array[:'CENTRO', :'POLANCO']::uuid[]), 0::bigint,
          'live_days: another tenant gets no rows either');
select is(pg_temp.days_of(:POLANCO_MGR, 'app.sales_recounting_live_days', array[:'CENTRO']::uuid[]), 0::bigint,
          'live_days: a member who cannot see Centro gets nothing for it');

-- #431: a pending day with a POS order or SR sales keeps the re-count message; one with neither does not.
-- 2026-10-10 has SR sales and a POS order; drop the order: the SR sales alone still owe the day.
delete from public.pos_order where location_id = :'CENTRO' and business_date = '2026-10-10';
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-10-10","to":"2026-10-10"}', :'CENTRO')) -> 'error',
          jsonb_build_object('code', 'no_data', 'message', :RECOUNTING),
          'a pending day with SR sales but no POS order: still "being re-counted"');
-- 2026-10-20 has neither.
update public.pos_sales_cutover_pending set from_date = '2026-10-20', to_date = '2026-10-20'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-10-20","to":"2026-10-20"}', :'CENTRO')) -> 'error',
          jsonb_build_object('code', 'no_data', 'message', 'No sales loaded for the period'),
          'a pending day with no POS order and no SR sales: the generic message');
select is(pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L, %L)', 'net_sales', '{"from":"2026-10-20","to":"2026-10-20"}',
            array[:'CENTRO']::uuid[])) #>> '{error,message}',
          'No net_sales data for the period', 'compare_locations: the generic message too');
-- Polanco sells on 2026-10-20 (a copy of its 10-09 row), Centro has nothing and a pending day there:
-- Centro is named with the locations without a figure, not as being re-counted.
insert into public.daily_sales_agg (tenant_id, location_id, source_id, batch_id, business_date, net_sales, tax,
                                    tickets, guests, discounts, cancellations_amount, cancellations_count, payment_mix, tips)
select tenant_id, location_id, source_id, batch_id, '2026-10-20', net_sales, tax, tickets, guests, discounts,
       cancellations_amount, cancellations_count, payment_mix, tips
from public.daily_sales_agg where location_id = :'POLANCO' and business_date = '2026-10-09';
create temp table by_location_none as
  select pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L)', 'net_sales', '{"from":"2026-10-20","to":"2026-10-20"}')) as r;
select is((select jsonb_agg(x ->> 'name') from by_location_none, jsonb_array_elements(r #> '{data,rows}') x),
          '["Polanco"]', 'compare_locations ranks Polanco only');
select is((select r -> 'flags' from by_location_none) @> jsonb_build_array(app.flag('closed_locations', 'Centro no abre ese día.')), true,
          'compare_locations puts Centro with the locations without a figure (10-20 is after business today, so no open day)');
select is((select r -> 'flags' from by_location_none) @> jsonb_build_array(app.flag('recounting_locations', 'Estoy recalculando las ventas de: Centro.')), false,
          'and not as being re-counted: its pending day has neither orders nor SR sales');

-- #431 (get_data_status): orders but no sales. 2026-10-13 is a Tuesday (weekday 2); the business date is 2026-10-14.
insert into public.pos_order (tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at)
values (:'TENANT', :'CENTRO', '2026-10-13', 'R-1013', 'dine_in', now(), gen_random_uuid(),
        gen_random_uuid(), gen_random_uuid(), now());
update public.pos_sales_cutover_pending set from_date = '2026-10-13', to_date = '2026-10-13'
where tenant_id = :'TENANT' and location_id = :'CENTRO';
update public.location set closed_weekdays = '{2}' where id = :'CENTRO';
select is(pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO'), '2026-10-14') -> 'flags', '[]',
          'get_data_status: a closed day with orders but no sales is not listed as missing, so it is not named either');
update public.location set closed_weekdays = '{}' where id = :'CENTRO';
select is(pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO'), '2026-10-14') -> 'flags',
          jsonb_build_array(app.flag('recounting', 'Estoy recalculando las ventas del 13 de octubre por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.')),
          'get_data_status: an open day with orders is listed as missing, and named');

select * from finish();
rollback;
