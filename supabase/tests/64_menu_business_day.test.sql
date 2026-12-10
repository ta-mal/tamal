-- #486, #496. Layer: integrity (supabase/migrations/20261211180000_menu_business_day.sql and
-- 20261211190000_menu_business_day_followups.sql).
-- A menu price changed between midnight and the location's POS cutoff starts with the business day it was
-- made in (the one the POS push prices that night's sales on), not the new calendar day. A row that already
-- starts on the calendar day is the current one and the edit takes its place. The lookup names the tenant and
-- a location that is not found is an error. Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000486'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000486'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000486'''
\set OWN '''11111111-1111-4111-8111-111111110486'''
\set CAT '''c0000000-0000-7000-8000-000000000486'''
\set FISH '''17000000-0000-7000-8000-000000000486'''
\set SOUP '''27000000-0000-7000-8000-000000000486'''
\set RICE '''37000000-0000-7000-8000-000000000486'''

insert into public.tenant (id, name) values (:TA, 'Taquería de la noche');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff)
values (:TA, :A2, 'Madrugada', 'America/Mexico_City', '03:00');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :OWN, 'owner', null, true);
insert into public.menu_category (tenant_id, id, name) values (:TA, :CAT, 'Platos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind)
values (:TA, :FISH, null, 'Pescado del día', :CAT, 'dish'),
       (:TA, :SOUP, null, 'Sopa', :CAT, 'dish'),
       (:TA, :RICE, null, 'Arroz', :CAT, 'dish');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :FISH, 38000, '2026-01-01', null),
       -- the soup: an approved price already starts on the calendar day (2026-12-10), the old one ended the day before
       (:TA, :A2, :SOUP, 38000, '2026-01-01', '2026-12-09'),
       (:TA, :A2, :SOUP, 40000, '2026-12-10', null),
       -- the rice: the same, and a one-day row of the business day itself between them
       (:TA, :A2, :RICE, 38000, '2026-01-01', '2026-12-08'),
       (:TA, :A2, :RICE, 39000, '2026-12-09', '2026-12-09'),
       (:TA, :A2, :RICE, 40000, '2026-12-10', null);

-- Mexico City is UTC-6 in December: 07:30Z is 01:30 local.
select is(app.menu_business_day(:TA, :A1, '2026-12-10 07:30:00+00'), date '2026-12-09',
          'at 01:30, before the 05:00 cutoff, it is still the business day before');
select is(app.menu_business_day(:TA, :A1, '2026-12-10 10:59:00+00'), date '2026-12-09', 'a minute before the cutoff too');
select is(app.menu_business_day(:TA, :A1, '2026-12-10 11:00:00+00'), date '2026-12-10', 'at the cutoff the new day starts');
select is(app.menu_business_day(:TA, :A1, '2026-12-10 20:00:00+00'), date '2026-12-10', 'in the afternoon it is the calendar day');
select is(app.menu_business_day(:TA, :A2, '2026-12-10 07:30:00+00'), date '2026-12-09',
          'a location with a 03:00 cutoff: 01:30 is still the day before');
select is(app.menu_business_day(:TA, :A2, '2026-12-10 09:30:00+00'), date '2026-12-10',
          'and 03:30 is the new day, as that location''s own cutoff says');
select is(app.menu_calendar_day(:TA, :A1, '2026-12-10 07:30:00+00'), date '2026-12-10',
          'the calendar day at 01:30 is already the new one');
select throws_ok($$select app.menu_business_day('aaaaaaaa-0000-7000-8000-000000000486', gen_random_uuid(), '2026-12-10 07:30:00+00')$$,
                 'P0002', null, 'an unknown location is an error, not another location''s time zone');
select throws_ok($$select app.menu_business_day(gen_random_uuid(), 'a1a1a1a1-0000-7000-8000-000000000486', '2026-12-10 07:30:00+00')$$,
                 'P0002', null, 'a location of another tenant is not found');
select throws_ok($$select app.menu_calendar_day(gen_random_uuid(), 'a1a1a1a1-0000-7000-8000-000000000486', '2026-12-10 07:30:00+00')$$,
                 'P0002', null, 'the calendar day names the tenant too');
select ok(not has_function_privilege('authenticated', 'app.menu_business_day(uuid, uuid, timestamptz)', 'execute'),
          'an account never calls it');
select ok(not has_function_privilege('authenticated', 'app.menu_calendar_day(uuid, uuid, timestamptz)', 'execute'),
          'nor the calendar day');

-- The test hook of app.business_today still wins.
set local app.today = '2026-02-03';
select is(app.menu_business_day(:TA, :A1, '2026-12-10 07:30:00+00'), date '2026-02-03', 'app.today is a business date as is');
set local app.today = '';

-- The write uses it: a change at 01:30 local starts the day before and ends the old price two days before.
create function pg_temp.as_owner(sql text) returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000000486',
    'app_user_id', '11111111-1111-4111-8111-111111110486', 'app_role', 'owner', 'session', 'account',
    'location_ids', null)::text, true);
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

set local app.now = '2026-12-10 07:30:00+00';
select is(pg_temp.as_owner(
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000486', '{"price": 42000}', null, null, 'req-486')$$),
  'changed', 'the owner raises the fish at 01:30');
select results_eq(
  $$select price_gross, effective_from, effective_to from public.menu_item_price
    where menu_item_id = '17000000-0000-7000-8000-000000000486'
      and location_id = 'a1a1a1a1-0000-7000-8000-000000000486' order by effective_from$$,
  $$values (38000::bigint, date '2026-01-01', date '2026-12-08'), (42000::bigint, date '2026-12-09', null::date)$$,
  'the new price starts with the business day it was made in, the one the push reads');

-- Changed again at 02:00 (the row of the business day is changed in place, no second row).
set local app.now = '2026-12-10 08:00:00+00';
select is(pg_temp.as_owner(
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000486', '{"price": 45000}', null, null, 'req-486b')$$),
  'changed', 'and again at 02:00');
select results_eq(
  $$select price_gross, effective_from, effective_to from public.menu_item_price
    where menu_item_id = '17000000-0000-7000-8000-000000000486'
      and location_id = 'a1a1a1a1-0000-7000-8000-000000000486' order by effective_from$$,
  $$values (38000::bigint, date '2026-01-01', date '2026-12-08'), (45000::bigint, date '2026-12-09', null::date)$$,
  'the row of the business day changes in place after midnight');

-- A price that already starts on the calendar day (approved by the agent) is the current one.
select is(pg_temp.as_owner(
  $$select outcome from app.update_menu_item('27000000-0000-7000-8000-000000000486', '{"price": 42000}', 'a2a2a2a2-0000-7000-8000-000000000486', null, 'req-486c')$$),
  'changed', 'the owner raises the soup at 01:30, its new price already starts today');
select results_eq(
  $$select price_gross, effective_from, effective_to from public.menu_item_price
    where menu_item_id = '27000000-0000-7000-8000-000000000486' order by effective_from$$,
  $$values (38000::bigint, date '2026-01-01', date '2026-12-08'), (42000::bigint, date '2026-12-09', null::date)$$,
  'one row from the business day on: the push and the pull read the same price, and nothing is replaced at 05:00');

-- The same with a one-day row of the business day between them: the edit replaces it.
select is(pg_temp.as_owner(
  $$select outcome from app.update_menu_item('37000000-0000-7000-8000-000000000486', '{"price": 42000}', 'a2a2a2a2-0000-7000-8000-000000000486', null, 'req-486d')$$),
  'changed', 'the owner raises the rice at 01:30, with a one-day row of the business day');
select results_eq(
  $$select price_gross, effective_from, effective_to from public.menu_item_price
    where menu_item_id = '37000000-0000-7000-8000-000000000486' order by effective_from$$,
  $$values (38000::bigint, date '2026-01-01', date '2026-12-08'), (42000::bigint, date '2026-12-09', null::date)$$,
  'the one-day row is gone, the earlier price still ends the day before');

select * from finish();
rollback;
