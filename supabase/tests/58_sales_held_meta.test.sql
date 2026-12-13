-- #343. Layer: the read RPCs' meta says how many POS sales are held for review on the answer's
-- days, and for how much (supabase/migrations/20261210120000_sales_held_meta.sql). On the seed
-- (El Güero, SR sales every day to 2026-10-11, today 2026-10-12) with POS orders and their stored
-- gaps written as the backend writes them: which gaps count, which days, every kind of answer,
-- compare_periods' two periods, a no_data answer, who sees what.
begin;
select * from no_plan();

\set CENTRO '705e8e51-376b-5785-adbb-405eff4e2a22'
\set POLANCO 'fdda5e3b-6bcd-5c48-a6de-f524be37463e'
\set TENANT '03299e41-28bd-5779-bcc6-0e5e76580fad'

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

-- A stored POS order of the seed tenant with its total, and its gap when a reason is given.
create function pg_temp.order_with_gap(loc uuid, day date, folio text, total bigint, reason text)
returns uuid language plpgsql as $$
declare o uuid := gen_random_uuid();
begin
  insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at,
                                opened_by, assigned_to, device_id, client_updated_at, change_seq, total)
  values (o, '03299e41-28bd-5779-bcc6-0e5e76580fad', loc, day, folio, 'counter', now(),
          gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 1, total);
  if reason is not null then
    insert into public.pos_sales_gap (tenant_id, location_id, order_id, business_date, reason, detail)
    values ('03299e41-28bd-5779-bcc6-0e5e76580fad', loc, o, day, reason, 'test');
  end if;
  return o;
end $$;

-- The order's last clean version, counted in the sales facts: a ticket under the order's fact key
-- (a copy of one of the seed's tickets with that total).
create function pg_temp.counted_ticket(o uuid, amount bigint, st text default 'paid', voids boolean default false)
returns void language plpgsql as $$
begin
  insert into public.sale_ticket
  select (jsonb_populate_record(null::public.sale_ticket, to_jsonb(t) || jsonb_build_object(
            'id', app.pos_sales_fact_id(t.tenant_id, 'order', o), 'external_id', o::text, 'total', amount,
            'status', st, 'voids_only', voids))).*
  from public.sale_ticket t
  where t.tenant_id = '03299e41-28bd-5779-bcc6-0e5e76580fad'
  limit 1;
end $$;

\set OWNER '''{"app_role":"owner","session":"account","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":null}'''
\set POLANCO_MGR '''{"app_role":"manager","session":"account","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":["fdda5e3b-6bcd-5c48-a6de-f524be37463e"]}'''
\set OTHER_TENANT '''{"app_role":"owner","session":"account","tenant_id":"5d0c1f4e-0000-4000-8000-000000000001","location_ids":null}'''
\set CASHIER '''{"app_role":"cashier","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":null}'''
\set DAYS '''{"from":"2026-10-09","to":"2026-10-10"}'''

select ok(has_function_privilege('authenticated', 'app.sales_held(uuid[], date, date, date, date)', 'execute')
          and has_function_privilege('authenticated', 'app.with_held_sales(jsonb, jsonb)', 'execute')
          and not has_function_privilege('anon', 'app.sales_held(uuid[], date, date, date, date)', 'execute')
          and not has_function_privilege('anon', 'app.with_held_sales(jsonb, jsonb)', 'execute'),
          'the readers (authenticated) run the helpers; anon does not');
select ok((select prosecdef and proconfig @> array['search_path=""']
           from pg_proc where oid = 'app.sales_held(uuid[], date, date, date, date)'::regprocedure),
          'app.sales_held is a definer (the gaps are backend-only) with an empty search_path, which checks the tenant, permission and locations itself');

-- No held sale: no key -------------------------------------------------------------------------------
select ok(not (pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :DAYS, :'CENTRO')) -> 'meta' ? 'held_sales'),
          'an answer with no held sale has no held_sales key');

-- C-0001: a $50.00 ticket edited to $56.00 without permission: the figures keep the $50.00.
create temp table edited as
  select pg_temp.order_with_gap(:'CENTRO', '2026-10-10', 'C-0001', 5600, 'held: permission_missing') as id;
select from pg_temp.counted_ticket((select id from edited), 5000);
select from pg_temp.order_with_gap(:'CENTRO', '2026-10-09', 'C-0002', 10000, 'held: sync_conflict');  -- new: not counted
select from pg_temp.order_with_gap(:'CENTRO', '2026-10-10', 'C-0003', 99900, 'unknown_item');      -- not a hold
select from pg_temp.order_with_gap(:'CENTRO', '2026-10-10', 'C-0004', 77700, 'before cut-over');   -- not a hold
select from pg_temp.order_with_gap(:'CENTRO', '2026-10-10', 'C-0005', 88800, null);                -- no gap
select from pg_temp.order_with_gap(:'CENTRO', '2026-10-01', 'C-0006', 3000, 'held: identity_unverified');
select from pg_temp.order_with_gap(:'POLANCO', '2026-10-10', 'P-0001', 2000, 'held: merged_into');

-- Every kind of period answer --------------------------------------------------------------------------
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :DAYS, :'CENTRO')) #> '{meta,held_sales}',
          jsonb_build_object('count', 2, 'amount', app.money(15600), 'counted', app.money(5000)),
          'get_sales_summary: the held orders of the period and location, not other gaps, days or locations; '
          'and what the figures already count of them (the edited order''s clean ticket)');
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :DAYS, :'CENTRO')) #>> '{meta,held_sales,amount,text}',
          '$156.00', 'the amount in pesos, as every money text');
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L)', :DAYS)) #> '{meta,held_sales}',
          jsonb_build_object('count', 3, 'amount', app.money(17600), 'counted', app.money(5000)),
          'every location the answer covers');
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', '{"from":"2026-10-10","to":"2026-10-10"}', :'CENTRO')) #> '{meta,held_sales,count}',
          '1', 'only the days of the period');
select is(pg_temp.rpc(:OWNER, format('api.get_top_dishes(%L, %L, location_id => %L)', :DAYS, 'units', :'CENTRO')) #> '{meta,held_sales,count}',
          '2', 'get_top_dishes');
select is(pg_temp.rpc(:OWNER, format('api.get_sales_breakdown(%L, %L, %L)', :DAYS, 'category', :'CENTRO')) #> '{meta,held_sales,count}',
          '2', 'get_sales_breakdown');
select is(pg_temp.rpc(:OWNER, format('api.get_cancellations(%L, %L, %L)', :DAYS, 'cancellations', :'CENTRO')) #> '{meta,held_sales,count}',
          '2', 'get_cancellations');
select is(pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L)', 'net_sales', :DAYS)) #> '{meta,held_sales,count}',
          '3', 'compare_locations');
select ok(not (pg_temp.rpc(:OWNER, format('api.get_data_status(%L)', :'CENTRO')) -> 'meta' ? 'held_sales'),
          'get_data_status (no period) carries none');
-- The cost readers need the backend's cost job's snapshots, as 75_rpcs_rest7.test.sql computes them.
select ok(app.compute_dish_costs(:'TENANT', '2026-10-01', '2026-10-12') > 0, 'dish cost snapshots computed');
select is(pg_temp.rpc(:OWNER, format('api.get_food_cost_pct(%L, %L)', :DAYS, :'CENTRO')) #> '{meta,held_sales,count}',
          '2', 'get_food_cost_pct (a figure over the period''s sales)');
select is(pg_temp.rpc(:OWNER, format('api.get_menu_engineering(%L, %L)', :DAYS, :'CENTRO')) #> '{meta,held_sales,count}',
          '2', 'get_menu_engineering');
create temp table cost_answers as
  select pg_temp.rpc(:OWNER, format('api.get_dish_margin(%L, %L)', 'tacos al pastor', :'CENTRO')) as margin,
         pg_temp.rpc(:OWNER, format('api.get_cost_alerts(%L, %L)', '"last_30d"', :'CENTRO')) as alerts;
select is((select (margin ->> 'ok') || '/' || (alerts ->> 'ok') from cost_answers), 'true/true', 'both cost readers answer');
select ok((select not (margin -> 'meta' ? 'held_sales') and not (alerts -> 'meta' ? 'held_sales') from cost_answers),
          'get_dish_margin (a cost date) and get_cost_alerts (a price window) carry none');

-- compare_periods: both periods, each order once ---------------------------------------------------------
select is(pg_temp.rpc(:OWNER, format('api.compare_periods(%L, %L, %L, %L)', 'net_sales',
            '{"from":"2026-10-10","to":"2026-10-10"}', '{"from":"2026-10-01","to":"2026-10-01"}', :'CENTRO')) #> '{meta,held_sales}',
          jsonb_build_object('count', 2, 'amount', app.money(8600), 'counted', app.money(5000)),
          'compare_periods: one count over both periods');
select is(pg_temp.rpc(:OWNER, format('api.compare_periods(%L, %L, %L, %L)', 'net_sales', :DAYS, :DAYS, :'CENTRO')) #> '{meta,held_sales,count}',
          '2', 'the same period twice counts each order once');
select is(pg_temp.rpc(:OWNER, format('api.compare_periods(%L, %L, %L, %L)', 'net_sales',
            '{"from":"2026-10-02","to":"2026-10-03"}', '{"from":"2026-10-04","to":"2026-10-05"}', :'CENTRO')) -> 'meta' ? 'held_sales',
          false, 'two periods with none: no key');

-- A no_data answer: the held sales are why the period looks empty ----------------------------------------
select from pg_temp.order_with_gap(:'CENTRO', '2026-10-12', 'C-0007', 4500, 'held: permission_missing');
\set TODAY '''{"from":"2026-10-12","to":"2026-10-12"}'''
create temp table today_answers as
  select pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :TODAY, :'CENTRO')) as summary,
         pg_temp.rpc(:OWNER, format('api.compare_locations(%L, %L, array[%L]::uuid[])', 'net_sales', :TODAY, :'CENTRO')) as locs,
         pg_temp.rpc(:OWNER, format('api.get_cancellations(%L, %L, %L)', :TODAY, 'cancellations', :'CENTRO')) as cancels;
select is((select summary #>> '{error,code}' from today_answers), 'no_data', 'today has no counted sales yet');
select is((select summary #> '{meta,held_sales}' from today_answers),
          jsonb_build_object('count', 1, 'amount', app.money(4500), 'counted', app.money(0)),
          'and its meta says a sale is held, none of it counted');
select is((select (locs #>> '{error,code}') || '/' || (locs #>> '{meta,held_sales,count}') from today_answers), 'no_data/1',
          'compare_locations'' no_data says it too');
select is((select (cancels #>> '{error,code}') || '/' || (cancels #>> '{meta,held_sales,count}') from today_answers), 'no_data/1',
          'get_cancellations'' no_data says it too');

-- #423: the four other sales readers' no_data answers say it too -----------------------------------------
create temp table today_more as
  select pg_temp.rpc(:OWNER, format('api.get_top_dishes(%L, %L, location_id => %L)', :TODAY, 'units', :'CENTRO')) as dishes,
         pg_temp.rpc(:OWNER, format('api.get_sales_breakdown(%L, %L, %L)', :TODAY, 'category', :'CENTRO')) as breakdown,
         pg_temp.rpc(:OWNER, format('api.get_food_cost_pct(%L, %L)', :TODAY, :'CENTRO')) as food_cost,
         pg_temp.rpc(:OWNER, format('api.get_menu_engineering(%L, %L)', :TODAY, :'CENTRO')) as engineering;
select is((select (dishes #>> '{error,code}') || '/' || (dishes #>> '{meta,held_sales,count}') from today_more), 'no_data/1',
          'get_top_dishes'' no_data says it too');
select is((select (breakdown #>> '{error,code}') || '/' || (breakdown #>> '{meta,held_sales,count}') from today_more), 'no_data/1',
          'get_sales_breakdown'' no_data says it too');
select is((select (food_cost #>> '{error,code}') || '/' || (food_cost #>> '{meta,held_sales,count}') from today_more), 'no_data/1',
          'get_food_cost_pct'' no_data says it too');
select is((select (engineering #>> '{error,code}') || '/' || (engineering #>> '{meta,held_sales,count}') from today_more), 'no_data/1',
          'get_menu_engineering'' no_data says it too');
select is((select dishes #>> '{error,message}' || '|' || (food_cost #>> '{error,message}') from today_more),
          'No dish sales loaded for the period|No costed dish sales for the period',
          'the no_data messages stay as they were');
select is(pg_temp.rpc(:OWNER, format('api.get_top_dishes(%L, %L, location_id => %L)', :TODAY, 'units', :'POLANCO')) #>> '{error,code}',
          'no_data', 'Polanco has no sales today either');
select ok(not (pg_temp.rpc(:OWNER, format('api.get_top_dishes(%L, %L, location_id => %L)', :TODAY, 'units', :'POLANCO')) -> 'meta' ? 'held_sales'),
          'a no_data answer with no held sale on its days has no key');

-- #426 (1): a breakdown by staff, hour or channel with no ticket data keeps its own no_data answer, with
-- no held_sales, even though a held sale sits on the day (C-0007 above).
create temp table no_ticket_data as
  select d.dim, pg_temp.rpc(:OWNER, format('api.get_sales_breakdown(%L, %L, %L)', :TODAY, d.dim, :'CENTRO')) as r
  from unnest(array['staff', 'hour', 'channel']) as d(dim);
select is((select string_agg(dim || ': ' || (r #>> '{error,code}') || ' / ' || (r #>> '{error,message}'), '; ' order by dim)
           from no_ticket_data),
          'channel: no_data / The source has no ticket data to break sales down by channel; '
          'hour: no_data / The source has no ticket data to break sales down by hour; '
          'staff: no_data / The source has no ticket data to break sales down by staff',
          'by staff, hour or channel: the source-has-no-ticket-data no_data, as before');
select is((select count(*) from no_ticket_data where coalesce(r -> 'meta' ? 'held_sales', false)), 0::bigint,
          'and none of them carries held_sales');

-- #426 (2): a day being re-counted answers the re-count message on the four readers, not "no data" ------
insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
values (:'TENANT', :'CENTRO', '2026-10-12', '2026-10-12');
create temp table recounted_today as
  select pg_temp.rpc(:OWNER, format('api.get_top_dishes(%L, %L, location_id => %L)', :TODAY, 'units', :'CENTRO')) as dishes,
         pg_temp.rpc(:OWNER, format('api.get_sales_breakdown(%L, %L, %L)', :TODAY, 'category', :'CENTRO')) as breakdown,
         pg_temp.rpc(:OWNER, format('api.get_food_cost_pct(%L, %L)', :TODAY, :'CENTRO')) as food_cost,
         pg_temp.rpc(:OWNER, format('api.get_menu_engineering(%L, %L)', :TODAY, :'CENTRO')) as engineering;
select is((select dishes #>> '{error,code}' || '/' || (dishes #>> '{error,message}') from recounted_today),
          'no_data/the period''s sales are being re-counted', 'get_top_dishes answers the re-count message');
select is((select breakdown #>> '{error,code}' || '/' || (breakdown #>> '{error,message}') from recounted_today),
          'no_data/the period''s sales are being re-counted', 'get_sales_breakdown answers the re-count message');
select is((select food_cost #>> '{error,code}' || '/' || (food_cost #>> '{error,message}') from recounted_today),
          'no_data/the period''s sales are being re-counted', 'get_food_cost_pct answers the re-count message');
select is((select engineering #>> '{error,code}' || '/' || (engineering #>> '{error,message}') from recounted_today),
          'no_data/the period''s sales are being re-counted', 'get_menu_engineering answers the re-count message');
delete from public.pos_sales_cutover_pending where tenant_id = :'TENANT' and location_id = :'CENTRO';

-- Who sees what ------------------------------------------------------------------------------------------
select is(pg_temp.rpc(:POLANCO_MGR, format('api.get_sales_summary(%L)', :DAYS)) #> '{meta,held_sales}',
          jsonb_build_object('count', 1, 'amount', app.money(2000), 'counted', app.money(0)),
          'a member sees only the locations they see');
select is(pg_temp.rpc(:CASHIER, format('app.sales_held(array[%L]::uuid[], %L, %L)', :'CENTRO', '2026-10-01', '2026-10-31')),
          null, 'a token without reports.read gets nothing, even calling the helper');
select is(pg_temp.rpc(:POLANCO_MGR, format('app.sales_held(array[%L, %L]::uuid[], %L, %L)', :'CENTRO', :'POLANCO', '2026-10-01', '2026-10-31')) -> 'count',
          '1', 'even when the helper is asked for a location they do not see');
select is(pg_temp.rpc(:OTHER_TENANT, format('app.sales_held(array[%L]::uuid[], %L, %L)', :'CENTRO', '2026-10-01', '2026-10-31')),
          null, 'another tenant gets nothing for this tenant''s location ids');
select is(pg_temp.rpc('{}', format('app.sales_held(array[%L]::uuid[], %L, %L)', :'CENTRO', '2026-10-01', '2026-10-31')),
          null, 'no claims, nothing');

-- `counted` is only what the figures count: a paid ticket, not voids-only, not on a re-counted day ------
\set D5 '''{"from":"2026-10-05","to":"2026-10-05"}'''
create temp table d5 as select
  pg_temp.order_with_gap(:'CENTRO', '2026-10-05', 'C-0010', 1000, 'held: permission_missing') as cancelled,
  pg_temp.order_with_gap(:'CENTRO', '2026-10-05', 'C-0011', 2000, 'held: permission_missing') as voids,
  pg_temp.order_with_gap(:'CENTRO', '2026-10-05', 'C-0012', 3000, 'held: permission_missing') as paid;
select from pg_temp.counted_ticket((select cancelled from d5), 900, 'cancelled');  -- a cancel reopened and sold
select from pg_temp.counted_ticket((select voids from d5), 0, 'paid', true);
select from pg_temp.counted_ticket((select paid from d5), 2500);
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :D5, :'CENTRO')) #> '{meta,held_sales}',
          jsonb_build_object('count', 3, 'amount', app.money(6000), 'counted', app.money(2500)),
          'a cancelled or voids-only clean ticket counts in no figure, so not in counted');
insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
values (:'TENANT', :'CENTRO', '2026-10-05', '2026-10-05');
select is(pg_temp.rpc(:OWNER, format('app.sales_held(array[%L]::uuid[], %L, %L)', :'CENTRO', '2026-10-05', '2026-10-05')),
          jsonb_build_object('count', 3, 'amount', app.money(6000), 'counted', app.money(0)),
          'a day being re-counted counts nothing in the figures, so nothing in counted');
delete from public.pos_sales_cutover_pending where tenant_id = :'TENANT' and location_id = :'CENTRO';

-- A cleared hold leaves (its gap is deleted once its projection is whole) ---------------------------------
delete from public.pos_sales_gap where tenant_id = :'TENANT' and reason like 'held: %' and business_date = '2026-10-09';
select is(pg_temp.rpc(:OWNER, format('api.get_sales_summary(%L, %L)', :DAYS, :'CENTRO')) #> '{meta,held_sales,count}',
          '1', 'a cleared hold is no longer counted');

select * from finish();
rollback;
