-- TM-1998 (#1998): a closed shift whose count differs from what the drawer should hold is one `cash_difference` alert
-- (migrations/20261230070000_alert_cash_difference.sql). Own tenants; rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001998'''
\set TB '''bbbbbbbb-0000-7000-8000-000000001998'''
\set UA '''0a0a0a0a-0000-7000-8000-000000001998'''
\set LA '''a1a1a1a1-0000-7000-8000-000000001998'''
\set LB '''b1b1b1b1-0000-7000-8000-000000001998'''
\set DEV '''d1d1d1d1-0000-7000-8000-000000001998'''
\set STAFF '''5a5a5a5a-0000-7000-8000-000000001998'''
\set SHORT '''c1c1c1c1-0000-7000-8000-000000001998'''
\set EVEN '''c2c2c2c2-0000-7000-8000-000000001998'''
\set OLD '''c3c3c3c3-0000-7000-8000-000000001998'''
\set OPEN '''c4c4c4c4-0000-7000-8000-000000001998'''
\set OTHER '''c5c5c5c5-0000-7000-8000-000000001998'''

insert into public.tenant (id, name) values (:TA, 'Fonda del corte'), (:TB, 'La otra fonda');
insert into public.location (tenant_id, id, name, timezone)
values (:TA, :LA, 'Uno', 'America/Mexico_City'), (:TB, :LB, 'Dos', 'America/Mexico_City');
insert into public.app_user (id, name) values (:UA, 'Prueba');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :UA, 'manager', null, true);
insert into public.staff (id, tenant_id, display_name, pos_role) values (:STAFF, :TA, 'Beto', 'cashier');

-- short $50.00 with a reason, even, short but closed 8 days ago, still open, and another tenant's short one
insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, status,
                              closed_at, closed_by, counted_cash, device_expected_cash, close_note, client_updated_at, change_seq)
values (:SHORT, :TA, :LA, :DEV, '2026-12-27', now() - interval '1 day', :STAFF, 70000, 'closed',
        now() - interval '20 hours', :STAFF, 65000, 70000, 'Cambio mal dado', now(), 1),
       (:EVEN, :TA, :LA, :DEV, '2026-12-26', now() - interval '2 days', :STAFF, 70000, 'closed',
        now() - interval '30 hours', :STAFF, 70000, 70000, null, now(), 2),
       (:OLD, :TA, :LA, :DEV, '2026-12-10', now() - interval '9 days', :STAFF, 70000, 'closed',
        now() - interval '8 days', :STAFF, 60000, 70000, null, now(), 3),
       (:OTHER, :TB, :LB, :DEV, '2026-12-27', now() - interval '1 day', :STAFF, 70000, 'closed',
        now() - interval '20 hours', :STAFF, 60000, 70000, null, now(), 4);
insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq)
values (:OPEN, :TA, :LA, :DEV, '2026-12-28', now(), :STAFF, 70000, now(), 5);

create function pg_temp.act(tenant text, role text) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'tenant_id', tenant, 'app_role', role,
    'app_user_id', '0a0a0a0a-0000-7000-8000-000000001998', 'session', 'account', 'location_ids', null::jsonb)::text, true)
$$;
grant execute on function pg_temp.act(text, text) to authenticated;

set local role authenticated;
select pg_temp.act(:TA, 'manager');
select lives_ok('select app.refresh_alerts()', 'a manager refreshes the alerts');
select results_eq($$ select kind, shift_id, location_id, ingredient_id, value from public.alert $$,
  $$ values ('cash_difference', 'c1c1c1c1-0000-7000-8000-000000001998'::uuid, 'a1a1a1a1-0000-7000-8000-000000001998'::uuid, null::uuid, 5000::numeric) $$,
  'only the short shift of the last week is an alert, worth its difference');
select results_eq($$ select data - 'closed_at' from public.alert $$,
  $$ values ('{"shift_id": "c1c1c1c1-0000-7000-8000-000000001998", "business_date": "2026-12-27", "staff_id": "5a5a5a5a-0000-7000-8000-000000001998",
               "staff_name": "Beto", "counted_cash": 65000, "expected_cash": 70000, "difference": -5000, "note": "Cambio mal dado"}'::jsonb) $$,
  'with the figures, who counted and why');
select is((select jsonb_typeof(data -> 'closed_at') from public.alert), 'string', 'and when it was closed');
select set_config('t.id', (select id::text from public.alert), true);

-- the same problem, read again: the same alert
select lives_ok('select app.refresh_alerts()', 'a second read');
select is((select id from public.alert), current_setting('t.id')::uuid, 'keeps the alert and writes no other');

-- who reads it: alerts.read and reports.read (shift money), as pos_shift
reset role;
create or replace function app.role_permissions(role_name text) returns text[] language sql immutable set search_path = '' as $$
  select case role_name when 'manager' then array['alerts.read', 'costing.read', 'reports.read']
                        when 'support' then array['alerts.read', 'costing.read'] else '{}'::text[] end
$$;
set local role authenticated;
select pg_temp.act(:TA, 'support');
select is((select count(*) from public.alert), 0::bigint, 'who has alerts.read and costing.read without reports.read does not see it');
select pg_temp.act(:TA, 'manager');
select is((select count(*) from public.alert), 1::bigint, 'who has both sees it');
select pg_temp.act(:TB, 'manager');
select is((select count(*) from public.alert), 0::bigint, 'another restaurant does not');
reset role;
update public.membership set role = 'support' where user_id = :UA;
set local role authenticated;
select pg_temp.act(:TA, 'support');
select throws_ok($$ select app.set_alert_seen(current_setting('t.id')::uuid, true) $$, '42501', null, 'support marks none');
reset role;
update public.membership set role = 'manager' where user_id = :UA;

-- marking it seen: the member is no support, but the permissions of the session (alerts.read, costing.read, no reports.read) decide
set local role authenticated;
select pg_temp.act(:TA, 'support');
select throws_ok($$ select app.set_alert_seen(current_setting('t.id')::uuid, true) $$, 'P0002', null,
                 'who lacks reports.read finds no cash difference to mark, though alerts.read and costing.read');
select pg_temp.act(:TA, 'manager');
-- TODO: #2017 whether a manager may mark her own drawer's difference as seen (app.set_alert_seen)
select lives_ok($$ select app.set_alert_seen(current_setting('t.id')::uuid, true) $$, 'who also holds reports.read marks it');
select is((select status from public.alert where id = current_setting('t.id')::uuid), 'acknowledged', 'and it is seen');
reset role;

-- what a row may be
select throws_ok($$ insert into public.alert (tenant_id, location_id, kind, shift_id, ingredient_id, value, data)
  values ('aaaaaaaa-0000-7000-8000-000000001998', 'a1a1a1a1-0000-7000-8000-000000001998', 'cash_difference', 'c2c2c2c2-0000-7000-8000-000000001998',
          gen_random_uuid(), 1, '{}') $$, null, null, 'a cash difference names a shift and nothing else');
select throws_ok($$ insert into public.alert (tenant_id, kind, shift_id, value, data)
  values ('aaaaaaaa-0000-7000-8000-000000001998', 'cash_difference', 'c2c2c2c2-0000-7000-8000-000000001998', 1, '{}') $$, '23514', null,
  'and its branch');
select throws_ok($$ insert into public.alert (tenant_id, location_id, kind, shift_id, value, data)
  values ('aaaaaaaa-0000-7000-8000-000000001998', 'a1a1a1a1-0000-7000-8000-000000001998', 'low_stock', 'c2c2c2c2-0000-7000-8000-000000001998', 1, '{}') $$,
  '23514', null, 'no other kind names a shift');
select throws_ok($$ insert into public.alert (tenant_id, location_id, kind, shift_id, value, data)
  select tenant_id, location_id, kind, shift_id, 1, '{}' from public.alert $$, '23505', null, 'a shift has one live alert');

-- a shift that is deleted takes its alert
delete from public.pos_shift where id = :SHORT;
select is((select count(*) from public.alert where tenant_id = :TA), 0::bigint, 'an alert does not keep its shift from being deleted, and goes with it');

select * from finish();
rollback;
