-- TM-212: who reads and writes the alerts, and what a row may be (migrations/20261225090000_alerts.sql). Two tenants of this test's
-- own; rolled back. The rules are tested through the route in apps/api/tests/pos/test_alerts_route_db.py.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000212'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000212'''
\set UA '''0a0a0a0a-0000-7000-8000-000000000212'''
\set LA '''a1a1a1a1-0000-7000-8000-000000000212'''
\set LA2 '''a2a2a2a2-0000-7000-8000-000000000212'''
\set LB '''b1b1b1b1-0000-7000-8000-000000000212'''
\set RICE '''11111111-0000-7000-8000-000000000212'''
\set BEEF '''22222222-0000-7000-8000-000000000212'''
\set OTHER '''33333333-0000-7000-8000-000000000212'''

insert into public.tenant (id, name) values (:TA, 'Fonda de las alertas'), (:TB, 'La otra fonda');
insert into public.location (tenant_id, id, name, timezone)
values (:TA, :LA, 'Uno', 'America/Mexico_City'), (:TA, :LA2, 'Dos', 'America/Mexico_City'), (:TB, :LB, 'Tres', 'America/Mexico_City');
insert into public.app_user (id, name) values (:UA, 'Prueba');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :UA, 'manager', array[:LA]::uuid[], false);
insert into public.ingredient (id, tenant_id, name, base_unit)
values (:RICE, :TA, 'Arroz', 'g'), (:BEEF, :TA, 'Res', 'g'), (:OTHER, :TB, 'Sal', 'g');
insert into public.ingredient_location (tenant_id, location_id, ingredient_id, min_qty)
values (:TA, :LA, :RICE, 100), (:TA, :LA2, :RICE, 100), (:TB, :LB, :OTHER, 100);
insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source)
values (:TA, :BEEF, 0.1, '2026-01-01', 'manual'), (:TA, :BEEF, 0.13, '2026-01-09', 'manual');

create function pg_temp.act(tenant text, session text, locs text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'tenant_id', tenant, 'app_role', 'manager',
    'app_user_id', '0a0a0a0a-0000-7000-8000-000000000212', 'session', session, 'location_ids', locs::jsonb)::text, true)
$$;
grant execute on function pg_temp.act(text, text, text) to authenticated;
\set ONLYA '''["a1a1a1a1-0000-7000-8000-000000000212"]'''

set local role authenticated;
select pg_temp.act(:TA, 'account', :ONLYA);
select lives_ok('select app.refresh_alerts()', 'a member refreshes the alerts of their restaurant');
select results_eq($$ select kind, location_id is null from public.alert order by 1 $$, $$ values ('low_stock', false), ('price_increase', true) $$,
                  'and reads the ones of the branch they see, and the restaurant''s');
select pg_temp.act(:TA, 'pin', :ONLYA);
select is((select string_agg(kind, ',') from public.alert), 'low_stock', 'a PIN session reads no alert that carries money, nor its data');
select pg_temp.act(:TB, 'account');
select is((select count(*) from public.alert), 0::bigint, 'another tenant reads none');
reset role;
select is((select count(*) from public.alert where tenant_id = :TB), 0::bigint, 'and a refresh writes only its own tenant''s');
select is((select count(*) from public.alert where tenant_id = :TA), 3::bigint, 'every branch''s, whoever reads');
select set_config('t.here', (select id::text from public.alert where tenant_id = :TA and location_id = :LA), true),
       set_config('t.there', (select id::text from public.alert where tenant_id = :TA and location_id = :LA2), true),
       set_config('t.price', (select id::text from public.alert where tenant_id = :TA and location_id is null), true);

set local role authenticated;
select pg_temp.act(:TA, 'account', :ONLYA);
select throws_ok($$ update public.tenant set alerts_read_at = null $$, '42501', null, 'nobody says the alerts were never read');
select throws_ok($$ insert into public.alert (tenant_id, kind, ingredient_id, value, data)
  values ('aaaaaaaa-0000-7000-8000-000000000212', 'price_increase', '11111111-0000-7000-8000-000000000212', 1, '{}') $$, '42501', null, 'nobody writes an alert directly');
select throws_ok($$ update public.alert set status = 'resolved' $$, '42501', null, 'nor changes one');
select throws_ok($$ delete from public.alert $$, '42501', null, 'nor deletes one');
select throws_ok($$ select * from app.alert_problems('bbbbbbbb-0000-7000-8000-000000000212') $$, '42501', null,
                 'nor asks what is wrong in a restaurant by its id');
select throws_ok($$ select * from app.price_rises('bbbbbbbb-0000-7000-8000-000000000212', current_date) $$, '42501', null, 'nor its prices');
reset role;
update public.membership set role = 'support' where user_id = :UA;
set local role authenticated;
select throws_ok($$ select app.set_alert_seen(current_setting('t.here')::uuid, true) $$, '42501', null, 'support marks none');
reset role;
update public.membership set role = 'manager' where user_id = :UA;
set local role authenticated;
select lives_ok($$ select app.set_alert_seen(current_setting('t.here')::uuid, true, p_level => -1) $$, 'a level lower than the row''s');
select is((select status from public.alert where id = current_setting('t.here')::uuid), 'open', 'leaves it open: it got worse on the way');
select throws_ok($$ select app.set_alert_seen(current_setting('t.there')::uuid, true) $$, 'P0002', null, 'the alert of a branch they do not see is not found');
select lives_ok($$ select app.set_alert_seen(current_setting('t.here')::uuid, true) $$, 'the one of theirs is marked as seen');
select is((select status from public.alert where id = current_setting('t.here')::uuid), 'acknowledged', 'and it is');
select pg_temp.act(:TA, 'pin', :ONLYA);
select throws_ok($$ select app.set_alert_seen(current_setting('t.here')::uuid, false) $$, '42501', null, 'a PIN session marks nothing');
select pg_temp.act(:TB, 'account');
select throws_ok($$ select app.set_alert_seen(current_setting('t.price')::uuid, true) $$, '42501', null, 'nor does who is not a member there');
reset role;
select ok(not has_function_privilege('anon', 'app.refresh_alerts()', 'execute')
          and not has_function_privilege('anon', 'app.set_alert_seen(uuid, boolean, text, text, numeric)', 'execute'), 'anon runs neither function');

-- what a row may be
select throws_ok($$ insert into public.alert (tenant_id, location_id, kind, ingredient_id, value, data)
  select tenant_id, location_id, kind, ingredient_id, 0, '{}' from public.alert where id = current_setting('t.here')::uuid $$, '23505', null,
  'a problem has one live alert');
select lives_ok($$ insert into public.alert (tenant_id, location_id, kind, ingredient_id, value, data, status)
  select tenant_id, location_id, kind, ingredient_id, 0, '{}', 'resolved' from public.alert where id = current_setting('t.here')::uuid $$,
  'and any number that ended');
select throws_ok($$ update public.alert set threshold = null where id = current_setting('t.here')::uuid $$, '23514', null,
                 'a seen alert keeps how bad it was');
select throws_ok($$ update public.alert set location_id = null where id = current_setting('t.here')::uuid $$, '23514', null,
                 'a low stock names its branch');
select lives_ok($$ insert into public.alert (tenant_id, kind, ingredient_id, as_of, value, threshold, old_unit_price, new_unit_price, avg_unit_price)
  select 'aaaaaaaa-0000-7000-8000-000000000212', 'price_increase', '22222222-0000-7000-8000-000000000212', d::date, 30, 15, 0.1, 0.13, 0.1
  from generate_series(timestamp '2026-01-09', '2026-01-10', '1 day') d $$, 'the earlier plan''s rows, one a day, are still allowed');
delete from public.ingredient_price where ingredient_id = :BEEF;
select lives_ok($$ delete from public.ingredient where id = '22222222-0000-7000-8000-000000000212' $$, 'an alert does not keep its ingredient from being deleted');
select is((select count(*) from public.alert where id = current_setting('t.price')::uuid), 0::bigint, 'and goes with it');

select * from finish();
rollback;
