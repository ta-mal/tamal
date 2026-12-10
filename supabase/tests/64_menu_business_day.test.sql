-- #486. Layer: integrity (supabase/migrations/20261211180000_menu_business_day.sql).
-- A menu price changed between midnight and the location's POS cutoff starts with the business day it was
-- made in (the one the POS push prices that night's sales on), not the new calendar day. Rows are written
-- as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000486'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000486'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000486'''
\set OWN '''11111111-1111-4111-8111-111111110486'''
\set CAT '''c0000000-0000-7000-8000-000000000486'''
\set FISH '''17000000-0000-7000-8000-000000000486'''

insert into public.tenant (id, name) values (:TA, 'Taquería de la noche');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff)
values (:TA, :A2, 'Madrugada', 'America/Mexico_City', '03:00');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :OWN, 'owner', null, true);
insert into public.menu_category (tenant_id, id, name) values (:TA, :CAT, 'Platos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind)
values (:TA, :FISH, null, 'Pescado del día', :CAT, 'dish');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from)
values (:TA, :A1, :FISH, 38000, '2026-01-01');

-- Mexico City is UTC-6 in December: 07:30Z is 01:30 local.
select is(app.menu_business_day(:A1, '2026-12-10 07:30:00+00'), date '2026-12-09',
          'at 01:30, before the 05:00 cutoff, it is still the business day before');
select is(app.menu_business_day(:A1, '2026-12-10 10:59:00+00'), date '2026-12-09', 'a minute before the cutoff too');
select is(app.menu_business_day(:A1, '2026-12-10 11:00:00+00'), date '2026-12-10', 'at the cutoff the new day starts');
select is(app.menu_business_day(:A1, '2026-12-10 20:00:00+00'), date '2026-12-10', 'in the afternoon it is the calendar day');
select is(app.menu_business_day(:A2, '2026-12-10 07:30:00+00'), date '2026-12-09',
          'a location with a 03:00 cutoff: 01:30 is still the day before');
select is(app.menu_business_day(:A2, '2026-12-10 09:30:00+00'), date '2026-12-10',
          'and 03:30 is the new day, as that location''s own cutoff says');
select is(app.menu_business_day(gen_random_uuid(), '2026-12-10 07:30:00+00'), app.business_today(null),
          'an unknown location falls back to the calendar date of app.business_today');
select ok(not has_function_privilege('authenticated', 'app.menu_business_day(uuid, timestamptz)', 'execute'),
          'an account never calls it');

-- The test hook of app.business_today still wins.
set local app.today = '2026-02-03';
select is(app.menu_business_day(:A1, '2026-12-10 07:30:00+00'), date '2026-02-03', 'app.today is a business date as is');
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

select * from finish();
rollback;
