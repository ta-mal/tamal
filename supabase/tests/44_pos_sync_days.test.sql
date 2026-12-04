-- TM-287. Layer: sync read. The day changes what a device holds with no write: a price or a
-- recipe whose effective_from or effective_to is crossed. app.record_sync_day records, at one
-- location, every menu item whose price there or whose recipe has a date between the day it last
-- recorded (sync_counter.dated_through) and the location's business today, so a pull from an old
-- cursor sends those items again (docs/tamal/02-data-model.md section 3.3 "Sync numbers").
begin;
select * from no_plan();
set constraints all immediate;
set local app.today = '2026-12-03';

insert into public.tenant (id, name) values
  ('f3000000-0000-7000-8000-000000000000', 'Dias'), ('f4000000-0000-7000-8000-000000000000', 'Otro');
insert into public.location (tenant_id, id, name, timezone) values
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City'),
  ('f4000000-0000-7000-8000-000000000000', 'f4000000-0000-7000-8000-0000000000a1', 'Ajena', 'America/Mexico_City');

create function pg_temp.loc(code text) returns uuid language sql as $$
  select ('f3000000-0000-7000-8000-0000000000' || code)::uuid $$;
create function pg_temp.day(code text) returns int language sql as $$
  select app.record_sync_day('f3000000-0000-7000-8000-000000000000', pg_temp.loc(code)) $$;
create function pg_temp.dated(code text) returns date language sql as $$
  select app.sync_dated_through('f3000000-0000-7000-8000-000000000000', pg_temp.loc(code)) $$;
create temp table mark (loc text primary key, at bigint);
create function pg_temp.mark() returns void language sql as $$
  delete from mark;
  insert into mark select c, app.sync_head('f3000000-0000-7000-8000-000000000000', pg_temp.loc(c)) from unnest(array['a1', 'a2']) c $$;
-- the change rows of a location since the mark, oldest first
create function pg_temp.since(code text) returns text language sql as $$
  select coalesce(string_agg(c.entity_type || ':' || right(c.entity_id::text, 4), ',' order by c.seq), '')
  from public.sync_change c
  where c.tenant_id = 'f3000000-0000-7000-8000-000000000000' and c.location_id = pg_temp.loc(code)
    and c.seq > (select at from mark where mark.loc = code) $$;
-- a pull page from the mark: "type:code", ":gone" for a tombstone
create function pg_temp.page(code text) returns text language sql as $$
  select coalesce(string_agg(p.entity_type || ':' || right(p.entity_id::text, 4) || case when p.present then '' else ':gone' end, ',' order by p.seq), '')
  from app.pos_sync_page('f3000000-0000-7000-8000-000000000000', pg_temp.loc(code), (select at from mark where mark.loc = code),
                         app.sync_head('f3000000-0000-7000-8000-000000000000', pg_temp.loc(code)), 1000) p $$;
create function pg_temp.attempt(r text, stmt text) returns text language plpgsql as $$
begin
  execute format('set local role %I', r);
  begin
    execute stmt;
    reset role;
    return 'OK';
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

-- The menu. Item codes: 1001 its price goes up on the 5th, 1002 sold from the 5th, 1003 its price
-- ends on the 4th, 1004 its recipe starts on the 5th, 1005 nothing dated, 1006 priced at Dos only
-- from the 5th, 1007 sold at Uno from the 7th.
insert into public.menu_category (tenant_id, id, name) values
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-00000000c001', 'Platos');
insert into public.menu_item (tenant_id, id, name, category_id, kind) values
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-000000001001', 'Pozole', 'f3000000-0000-7000-8000-00000000c001', 'dish'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-000000001002', 'Nuevo', 'f3000000-0000-7000-8000-00000000c001', 'dish'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-000000001003', 'Se acaba', 'f3000000-0000-7000-8000-00000000c001', 'dish'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-000000001004', 'Con receta', 'f3000000-0000-7000-8000-00000000c001', 'dish'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-000000001005', 'Quieto', 'f3000000-0000-7000-8000-00000000c001', 'dish'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-000000001006', 'Solo en Dos', 'f3000000-0000-7000-8000-00000000c001', 'dish'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-000000001007', 'Despues', 'f3000000-0000-7000-8000-00000000c001', 'dish');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to) values
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-000000001001', 3500, '2026-01-01', '2026-12-04'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-000000001001', 4200, '2026-12-05', null),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-000000001002', 3000, '2026-12-05', null),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-000000001003', 2000, '2026-01-01', '2026-12-04'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-000000001004', 2500, '2026-01-01', null),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a2', 'f3000000-0000-7000-8000-000000001004', 2600, '2026-01-01', null),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-000000001005', 1500, '2026-01-01', null),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a2', 'f3000000-0000-7000-8000-000000001006', 1800, '2026-12-05', null),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-000000001007', 1900, '2026-12-07', null);
insert into public.recipe (tenant_id, id, menu_item_id, recipe_version, effective_from, status) values
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-000000009001', 'f3000000-0000-7000-8000-000000001004', 1, '2026-12-05', 'confirmed');

-- The first run at a location ---------------------------------------------------------------------
select is(pg_temp.dated('a1'), null, 'a location has recorded no day yet');
select pg_temp.mark();
select is(pg_temp.day('a1'), 4, 'the first run records every item whose price here or recipe began by today');
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'),
  'menu_item:1001,menu_item:1003,menu_item:1004,menu_item:1005 | ',
  'once each, at that location only: a device there may hold any of them since any day');
select is(pg_temp.dated('a1'), '2026-12-03'::date, 'and the location has recorded through today');
select is(pg_temp.day('a2'), 1, 'the other location records its own items');
select pg_temp.mark();
select is(pg_temp.day('a1'), 0, 'a second run the same day records nothing');
select is(pg_temp.since('a1'), '', 'and writes no change row');

-- The days pass ---------------------------------------------------------------------------------------
set local app.today = '2026-12-04';
select pg_temp.mark();
select is(pg_temp.day('a1'), 0, 'a day on which no date falls records nothing (a price that ends on the 4th still holds that day)');
select is(pg_temp.dated('a1'), '2026-12-04'::date, 'but the location has recorded through it');

set local app.today = '2026-12-05';
select pg_temp.mark();
select is(pg_temp.day('a1') || ',' || pg_temp.day('a2'), '4,2', 'on the 5th each location records what changes there');
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'),
  'menu_item:1001,menu_item:1002,menu_item:1003,menu_item:1004 | menu_item:1004,menu_item:1006',
  'a new price, a first price, an ended price and a starting recipe; an undated item is not recorded');
select is(pg_temp.page('a1') || ' | ' || pg_temp.page('a2'),
  'menu_item:1001,menu_item:1002,menu_item:1003:gone,menu_item:1004 | menu_item:1004,menu_item:1006',
  'a pull from before the day sends the new price, the item sold from today, the one whose price ended as a tombstone, and the recipe');

-- A missed day, and a day that goes back -------------------------------------------------------------
update public.menu_item_price set effective_to = '2026-12-08'
  where menu_item_id = 'f3000000-0000-7000-8000-000000001005';
set local app.today = '2026-12-10';
select pg_temp.mark();
select is(pg_temp.day('a1'), 2, 'nobody pulled for days: the next run records every date in between');
select is(pg_temp.since('a1'), 'menu_item:1005,menu_item:1007', 'the item sold from the 7th and the price that ended on the 8th');
set local app.today = '2026-12-06';
select pg_temp.mark();
select is(pg_temp.day('a1'), 2, 'a day that goes back (a new timezone) records the dates between it and the day recorded');
select is(pg_temp.since('a1'), 'menu_item:1005,menu_item:1007', 'the same two items');
select is(pg_temp.dated('a1'), '2026-12-06'::date, 'and the location has recorded through that day');

-- Refusals and rights ----------------------------------------------------------------------------------
select throws_ok($$select app.record_sync_day('f3000000-0000-7000-8000-000000000000', 'f4000000-0000-7000-8000-0000000000a1')$$,
  'P0002', null, 'a location of another tenant is refused');
select throws_ok($$select app.record_sync_day('f3000000-0000-7000-8000-000000000000', null)$$, 'P0002', null, 'and so is none');
select is(app.sync_dated_through('f4000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1'), null,
  'a pair that is not a location has recorded no day');
select ok(has_function_privilege('service_role', 'app.record_sync_day(uuid, uuid)', 'execute')
          and has_function_privilege('service_role', 'app.sync_dated_through(uuid, uuid)', 'execute'),
          'the backend records the days and reads how far they are recorded');
select is((select string_agg(p.proname, ',' order by p.proname) from pg_proc p
           where p.pronamespace = 'app'::regnamespace and p.proname in ('record_sync_day', 'sync_dated_through')
             and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
          null, 'a session runs neither');
set local app.today = '2026-12-07';
select is(pg_temp.attempt('service_role', $$select app.record_sync_day('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1')$$),
  'OK', 'the backend records a day with its own rights');

select * from finish();
rollback;
