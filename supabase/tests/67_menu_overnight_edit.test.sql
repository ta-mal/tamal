-- #507. Layer: integrity and audit (supabase/migrations/20261211233000_menu_overnight_edit.sql).
-- Between midnight and the POS cutoff a price row may already start on the calendar day (#496). An owner's
-- edit then is compared with the price the push prices the business day on (the row in effect that day),
-- and the audit's "before" is that price, with the calendar day's row it replaces as `upcoming`. An edit
-- equal to the calendar day's row but not to the business day's is a change: the row moves to the business
-- day, so a tablet that already pulled it is not held. Rows are written as postgres unless a test runs as a
-- role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000507'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000507'''
\set OWN '''11111111-1111-4111-8111-111111110507'''
\set CAT '''c0000000-0000-7000-8000-000000000507'''
\set RICE '''17000000-0000-7000-8000-000000000507'''
\set SOUP '''27000000-0000-7000-8000-000000000507'''
\set BEAN '''37000000-0000-7000-8000-000000000507'''
\set FISH '''47000000-0000-7000-8000-000000000507'''
\set CORN '''57000000-0000-7000-8000-000000000507'''
\set TACO '''67000000-0000-7000-8000-000000000507'''
\set TOST '''77000000-0000-7000-8000-000000000507'''
\set AGUA '''87000000-0000-7000-8000-000000000507'''
\set DUPE '''97000000-0000-7000-8000-000000000507'''
\set LONG '''07000000-0000-7000-8000-000000000507'''
\set TWIN '''d7000000-0000-7000-8000-000000000507'''
\set WIDE '''e7000000-0000-7000-8000-000000000507'''
\set NARROW '''f7000000-0000-7000-8000-000000000507'''
\set OPEN '''a7000000-0000-7000-8000-000000000507'''

insert into public.tenant (id, name) values (:TA, 'Fonda de la noche');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values (:TA, :OWN, 'owner', null, true);
insert into public.menu_category (tenant_id, id, name) values (:TA, :CAT, 'Platos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind)
values (:TA, :RICE, :A1, 'Arroz', :CAT, 'dish'),
       (:TA, :SOUP, :A1, 'Sopa', :CAT, 'dish'),
       (:TA, :BEAN, :A1, 'Frijoles', :CAT, 'dish'),
       (:TA, :FISH, :A1, 'Pescado', :CAT, 'dish'),
       (:TA, :CORN, :A1, 'Elote', :CAT, 'dish'),
       (:TA, :TACO, :A1, 'Taco', :CAT, 'dish'),
       (:TA, :TOST, :A1, 'Tostada', :CAT, 'dish'),
       (:TA, :AGUA, :A1, 'Agua', :CAT, 'dish'),
       (:TA, :DUPE, :A1, 'Torta', :CAT, 'dish'),
       (:TA, :LONG, :A1, 'Platillo largo', :CAT, 'dish'),
       (:TA, :TWIN, :A1, 'Platillo doble', :CAT, 'dish'),
       (:TA, :WIDE, :A1, 'Platillo ancho', :CAT, 'dish'),
       (:TA, :NARROW, :A1, 'Platillo angosto', :CAT, 'dish'),
       (:TA, :OPEN, :A1, 'Platillo abierto', :CAT, 'dish');
-- #540: the wide plate's own row of the business day starts on it and runs past the calendar day's row (to
-- mid-2027); the narrow plate's ends before it
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :WIDE, 39000, '2026-12-09', '2027-06-30'),
       (:TA, :A1, :WIDE, 40000, '2026-12-10', '2026-12-31'),
       (:TA, :A1, :NARROW, 39000, '2026-12-09', '2026-12-09'),
       (:TA, :A1, :NARROW, 40000, '2026-12-10', '2026-12-31'),
       (:TA, :A1, :OPEN, 39000, '2026-12-09', null),
       (:TA, :A1, :OPEN, 40000, '2026-12-10', '2026-12-31');
-- the twin plate: two rows start on the business day itself, then the calendar day's row
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :TWIN, 37000, '2026-12-09', '2026-12-09');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :TWIN, 38000, '2026-12-09', '2026-12-09');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :TWIN, 40000, '2026-12-10', null);
-- the long plate: an older row to mid-2027, and a calendar day's row that ends on 12-31
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :LONG, 39000, '2026-01-01', '2027-06-30');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :LONG, 40000, '2026-12-10', '2026-12-31');
-- the taco, the tostada, the water: 39000 at 0.16 through the business day, 40000 at 0.16 from the calendar day
insert into public.menu_item_price
  (tenant_id, location_id, menu_item_id, price_gross, tax_rate, effective_from, effective_to)
values (:TA, :A1, :TACO, 39000, 0.16, '2026-01-01', '2026-12-09'),
       (:TA, :A1, :TACO, 40000, 0.16, '2026-12-10', null),
       (:TA, :A1, :TOST, 39000, 0.16, '2026-01-01', '2026-12-09'),
       (:TA, :A1, :TOST, 40000, 0.16, '2026-12-10', null),
       (:TA, :A1, :AGUA, 39000, 0.16, '2026-01-01', '2026-12-09'),
       (:TA, :A1, :AGUA, 40000, 0.16, '2026-12-10', null);
-- the torta: two rows start on the calendar day (an agent-approved price added next to another)
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :DUPE, 39000, '2026-01-01', '2026-12-09');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :DUPE, 40000, '2026-12-10', null);
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values (:TA, :A1, :DUPE, 41000, '2026-12-10', null);
-- At 01:30 on 2026-12-10 the business day is 2026-12-09 and the calendar day 2026-12-10.
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to)
values -- the rice: a one-day row of the business day (39000), then the calendar day's row (40000)
       (:TA, :A1, :RICE, 38000, '2026-01-01', '2026-12-08'),
       (:TA, :A1, :RICE, 39000, '2026-12-09', '2026-12-09'),
       (:TA, :A1, :RICE, 40000, '2026-12-10', null),
       -- the soup, the beans: 39000 through the business day, 40000 from the calendar day
       (:TA, :A1, :SOUP, 39000, '2026-01-01', '2026-12-09'),
       (:TA, :A1, :SOUP, 40000, '2026-12-10', null),
       (:TA, :A1, :BEAN, 39000, '2026-01-01', '2026-12-09'),
       (:TA, :A1, :BEAN, 40000, '2026-12-10', null),
       -- the fish: the same price on both rows
       (:TA, :A1, :FISH, 40000, '2026-01-01', '2026-12-09'),
       (:TA, :A1, :FISH, 40000, '2026-12-10', null),
       -- the corn: no price on the business day, 40000 from the calendar day
       (:TA, :A1, :CORN, 40000, '2026-12-10', null);

create function pg_temp.as_owner(sql text) returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000000507',
    'app_user_id', '11111111-1111-4111-8111-111111110507', 'app_role', 'owner', 'session', 'account',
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

create function pg_temp.set_price(item uuid, price bigint) returns text language sql as $$
  select pg_temp.as_owner(format(
    $q$select outcome from app.update_menu_item(%L, '{"price": %s}', null, null, 'req-507')$q$, item, price)) $$;

create function pg_temp.edit(item uuid, changes text) returns text language sql as $$
  select pg_temp.as_owner(format(
    $q$select outcome from app.update_menu_item(%L, %L, null, null, 'req-507')$q$, item, changes)) $$;

create function pg_temp.audit(item uuid) returns jsonb language sql as $$
  select jsonb_build_object('before', a.before -> 'at' -> 'a1a1a1a1-0000-7000-8000-000000000507',
                            'after', a.after -> 'at' -> 'a1a1a1a1-0000-7000-8000-000000000507')
  from public.audit_log a
  where a.tenant_id = 'aaaaaaaa-0000-7000-8000-000000000507' and a.action = 'menu_item.updated'
    and a.entity_id = item $$;

create function pg_temp.rows(item uuid) returns table (price_gross bigint, effective_from date, effective_to date)
language sql as $$
  select p.price_gross, p.effective_from, p.effective_to from public.menu_item_price p
  where p.menu_item_id = item order by p.effective_from $$;

set local app.now = '2026-12-10 07:30:00+00';

-- 1. The audit's "before" is the business day's price, and the calendar day's row it replaces is recorded.
select is(pg_temp.set_price(:RICE, 42000), 'changed', 'the owner raises the rice at 01:30');
select is(pg_temp.audit(:RICE),
  '{"before": {"price": 39000, "upcoming": {"price": 40000, "tax_rate": null, "from": "2026-12-10"}},
    "after": {"price": 42000, "upcoming": null}}'::jsonb,
  'the audit says 39000 to 42000, the price the business day really had, and names the 40000 row it replaces');
select results_eq($$select * from pg_temp.rows('17000000-0000-7000-8000-000000000507')$$,
  $$values (38000::bigint, date '2026-01-01', date '2026-12-08'), (42000::bigint, date '2026-12-09', null::date)$$,
  'one row from the business day on, as before');

-- 2. An edit equal to the calendar day's row is a change: that row now starts with the business day.
select is(pg_temp.set_price(:SOUP, 40000), 'changed',
  'entering the calendar day''s price overnight is a change, not "same"');
select results_eq($$select * from pg_temp.rows('27000000-0000-7000-8000-000000000507')$$,
  $$values (39000::bigint, date '2026-01-01', date '2026-12-08'), (40000::bigint, date '2026-12-09', null::date)$$,
  'the 40000 row starts with the business day, so a tablet that pulled it is not held');
select is(pg_temp.audit(:SOUP),
  '{"before": {"price": 39000, "upcoming": {"price": 40000, "tax_rate": null, "from": "2026-12-10"}},
    "after": {"price": 40000, "upcoming": null}}'::jsonb,
  'and the audit says the business day went from 39000 to 40000');

-- 3. An edit equal to the business day's price but not the calendar day's drops the upcoming row.
select is(pg_temp.set_price(:BEAN, 39000), 'changed', 'keeping the business day''s price overnight is a change too');
select results_eq($$select * from pg_temp.rows('37000000-0000-7000-8000-000000000507')$$,
  $$values (39000::bigint, date '2026-01-01', date '2026-12-08'), (39000::bigint, date '2026-12-09', null::date)$$,
  'the 40000 row no longer starts at the cutoff');
select is(pg_temp.audit(:BEAN),
  '{"before": {"upcoming": {"price": 40000, "tax_rate": null, "from": "2026-12-10"}}, "after": {"upcoming": null}}'::jsonb,
  'the audit names only the upcoming row it replaced');

-- 4. Equal to both rows: nothing changes.
select is(pg_temp.set_price(:FISH, 40000), 'same', 'the same price on both rows is "same"');
select is(pg_temp.audit(:FISH), null, 'and writes no audit row');

-- 5. No price on the business day: entering the calendar day's price starts it with the business day.
select is(pg_temp.set_price(:CORN, 40000), 'changed', 'a price only the calendar day had is a change');
select results_eq($$select * from pg_temp.rows('57000000-0000-7000-8000-000000000507')$$,
  $$values (40000::bigint, date '2026-12-09', null::date)$$, 'it starts with the business day');
select is(pg_temp.audit(:CORN) -> 'before' -> 'price', 'null'::jsonb, 'the business day had no price before');

-- 6. A rate-only edit moves the calendar day's row with its price, and the audit says the price moved too.
select is(pg_temp.edit(:TACO, '{"tax_rate": "0.08"}'), 'changed', 'a new tax rate overnight is a change');
select results_eq($$select price_gross, tax_rate, effective_from, effective_to from public.menu_item_price
                    where menu_item_id = '67000000-0000-7000-8000-000000000507' order by effective_from$$,
  $$values (39000::bigint, 0.16::numeric, date '2026-01-01', date '2026-12-08'),
           (40000::bigint, 0.08::numeric, date '2026-12-09', null::date)$$,
  'the calendar day''s row starts with the business day at the new rate');
select is(pg_temp.audit(:TACO),
  '{"before": {"price": 39000, "tax_rate": 0.16, "upcoming": {"price": 40000, "tax_rate": 0.16, "from": "2026-12-10"}},
    "after": {"price": 40000, "tax_rate": 0.08, "upcoming": null}}'::jsonb,
  'the audit shows the business day''s price moving to the calendar day''s row''s, not only the rate');

-- 7. A client that echoes the rate both rows already have changes nothing.
select is(pg_temp.edit(:TOST, '{"tax_rate": "0.16"}'), 'same', 'an unchanged rate overnight is "same"');
select results_eq($$select price_gross, effective_from, effective_to from public.menu_item_price
                    where menu_item_id = '77000000-0000-7000-8000-000000000507' order by effective_from$$,
  $$values (39000::bigint, date '2026-01-01', date '2026-12-09'), (40000::bigint, date '2026-12-10', null::date)$$,
  'and the 40000 row still starts at the cutoff');

-- 8. An availability-only edit overnight leaves the prices alone.
select is(pg_temp.edit(:AGUA, '{"is_available": false}'), 'changed', 'the water is marked unavailable at 01:30');
select results_eq($$select price_gross, effective_from, effective_to from public.menu_item_price
                    where menu_item_id = '87000000-0000-7000-8000-000000000507' order by effective_from$$,
  $$values (39000::bigint, date '2026-01-01', date '2026-12-09'), (40000::bigint, date '2026-12-10', null::date)$$,
  'no price row moves');
select is(pg_temp.audit(:AGUA), '{"before": {"is_available": true}, "after": {"is_available": false}}'::jsonb,
  'the audit names only the availability');

-- 9. Two rows starting on the calendar day: both are replaced, so neither comes back at the cutoff.
select is(pg_temp.set_price(:DUPE, 42000), 'changed', 'the owner raises the torta at 01:30');
select results_eq($$select * from pg_temp.rows('97000000-0000-7000-8000-000000000507')$$,
  $$values (39000::bigint, date '2026-01-01', date '2026-12-08'), (42000::bigint, date '2026-12-09', null::date)$$,
  'one row from the business day on; the other calendar-day row is gone');
-- #531 item 1: the audit names both rows, the one moved (`upcoming`) and the other dropped (`dropped`), whichever is which
select is(
  (select array_agg(x order by x) from (
     select (pg_temp.audit(:DUPE) -> 'before' -> 'upcoming' ->> 'price')::bigint
     union all select (pg_temp.audit(:DUPE) -> 'before' -> 'dropped' -> 0 ->> 'price')::bigint) t(x)),
  array[40000, 41000]::bigint[], 'the audit names the 40000 and the 41000 rows');
select is(jsonb_array_length(pg_temp.audit(:DUPE) -> 'before' -> 'dropped'), 1, 'one row dropped besides the one moved');
select is(pg_temp.audit(:DUPE) -> 'after' -> 'dropped', 'null'::jsonb, 'and none left after');
select is(pg_temp.audit(:DUPE) -> 'before' -> 'cut', null, 'nothing is cut: no older row runs past the calendar day''s');

-- 10. #531 item 1 again: two rows start on the business day; the one that is not the business day's row goes too,
-- and the audit names it (`dropped`), the other one being the "before" price.
select is(pg_temp.set_price(:TWIN, 42000), 'changed', 'the owner raises the twin plate at 01:30');
select is(jsonb_array_length(pg_temp.audit(:TWIN) -> 'before' -> 'dropped'), 1, 'the extra row of the business day is dropped');
select is((pg_temp.audit(:TWIN) -> 'before' ->> 'price')::bigint + (pg_temp.audit(:TWIN) -> 'before' -> 'dropped' -> 0 ->> 'price')::bigint,
  75000::bigint, 'the audit names the 37000 and the 38000 rows, one as the price before and one as dropped');
select is(pg_temp.audit(:TWIN) -> 'before' -> 'dropped' -> 0 -> 'to', '"2026-12-09"'::jsonb, 'with where it ended');

-- 11. #531 item 3: an older row runs past the end of the calendar day's row: it is cut, and the audit shows it.
select is(pg_temp.set_price(:LONG, 42000), 'changed', 'the owner raises the long plate at 01:30');
select results_eq($$select * from pg_temp.rows('07000000-0000-7000-8000-000000000507')$$,
  $$values (39000::bigint, date '2026-01-01', date '2026-12-08'), (42000::bigint, date '2026-12-09', date '2026-12-31')$$,
  'the older row ends the day before the business day, so 2027 has no price');
select is(pg_temp.audit(:LONG) -> 'before' -> 'cut',
  '[{"price": 39000, "tax_rate": null, "from": "2026-01-01", "to": "2027-06-30"}]'::jsonb,
  'the audit shows the older row that ran to mid-2027');
select is(pg_temp.audit(:LONG) -> 'after' -> 'cut', '[{"from": "2026-01-01", "to": "2026-12-08"}]'::jsonb,
  'and where it ends now');

-- 11b. #540: the business day's own row starts on the business day and runs past the calendar day's row: the
-- edit deletes it, 2027 has no price, and the audit lists it in `cut` (after: null, the row is gone).
select is(pg_temp.set_price(:WIDE, 42000), 'changed', 'the owner raises the wide plate at 01:30');
select results_eq($$select * from pg_temp.rows('e7000000-0000-7000-8000-000000000507')$$,
  $$values (42000::bigint, date '2026-12-09', date '2026-12-31')$$,
  'the business day''s own row is gone, so 2027 has no price');
select is(pg_temp.audit(:WIDE) -> 'before' ->> 'price', '39000', 'the audit''s before is still the 39000');
select is(pg_temp.audit(:WIDE) -> 'before' -> 'cut',
  '[{"price": 39000, "tax_rate": null, "from": "2026-12-09", "to": "2027-06-30"}]'::jsonb,
  'the audit lists the row that ran to mid-2027');
select is(pg_temp.audit(:WIDE) -> 'after' -> 'cut', '[null]'::jsonb, 'and that it is gone');
-- the business day's own row has no end date (the usual shape): it runs past the calendar day's row too
select is(pg_temp.set_price(:OPEN, 42000), 'changed', 'the owner raises the open plate at 01:30');
select is(pg_temp.audit(:OPEN) -> 'before' -> 'cut',
  '[{"price": 39000, "tax_rate": null, "from": "2026-12-09", "to": null}]'::jsonb,
  'the audit lists the business day''s row that had no end');
select is(pg_temp.audit(:OPEN) -> 'after' -> 'cut', '[null]'::jsonb, 'and that it is gone');
-- the business day's row that ends before the calendar day's row is not a loss: nothing is cut
select is(pg_temp.set_price(:NARROW, 42000), 'changed', 'the owner raises the narrow plate at 01:30');
select is(pg_temp.audit(:NARROW) -> 'before' -> 'cut', null, 'nothing is cut: the business day''s row ends first');

-- 12. In the afternoon nothing is overnight: an equal price is "same".
set local app.now = '2026-12-10 20:00:00+00';
select is(pg_temp.set_price(:SOUP, 40000), 'same', 'in the day an equal price is "same", as always');

select * from finish();
rollback;
