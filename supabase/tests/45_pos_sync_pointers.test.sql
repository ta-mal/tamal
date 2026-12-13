-- TM-289. Layer: sync read. A held thing never points at one that is not held: archiving or
-- restoring a modifier group records the menu items that use it (MenuItem.modifier_group_ids),
-- and archiving or restoring a station records the items whose ticket prints there at its
-- location (MenuItem.station_id), so a pull from an old cursor sends those items again
-- (docs/tamal/02-data-model.md section 3.3 "Sync numbers").
begin;
select * from no_plan();
set constraints all immediate;
set local app.today = '2026-12-03';

insert into public.tenant (id, name) values ('f5000000-0000-7000-8000-000000000000', 'Punteros');
insert into public.location (tenant_id, id, name, timezone) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City');

create function pg_temp.loc(code text) returns uuid language sql as $$
  select ('f5000000-0000-7000-8000-0000000000' || code)::uuid $$;
create temp table mark (loc text primary key, at bigint);
create function pg_temp.mark() returns void language sql as $$
  delete from mark;
  insert into mark select c, app.sync_head('f5000000-0000-7000-8000-000000000000', pg_temp.loc(c)) from unnest(array['a1', 'a2']) c $$;
-- a pull page from the mark: "type:code", ":gone" for a tombstone
create function pg_temp.page(code text) returns text language sql as $$
  select coalesce(string_agg(p.entity_type || ':' || right(p.entity_id::text, 4) || case when p.present then '' else ':gone' end, ',' order by p.seq), '')
  from app.pos_sync_page('f5000000-0000-7000-8000-000000000000', pg_temp.loc(code), (select at from mark where mark.loc = code),
                         app.sync_head('f5000000-0000-7000-8000-000000000000', pg_temp.loc(code)), 1000) p $$;
create function pg_temp.pages() returns text language sql as $$ select pg_temp.page('a1') || ' | ' || pg_temp.page('a2') $$;

-- 1001 and 1002 use the group 6001, 1003 uses 6002; 1001 prints at the station 5001 of Uno.
insert into public.menu_category (tenant_id, id, name) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-00000000c001', 'Platos');
insert into public.menu_item (tenant_id, id, name, category_id, kind) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000001001', 'Pastor', 'f5000000-0000-7000-8000-00000000c001', 'dish'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000001002', 'Suadero', 'f5000000-0000-7000-8000-00000000c001', 'dish'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000001003', 'Gringa', 'f5000000-0000-7000-8000-00000000c001', 'dish');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from)
  select 'f5000000-0000-7000-8000-000000000000', l.id, i.id, 2800, '2026-01-01'
  from public.location l, public.menu_item i
  where l.tenant_id = 'f5000000-0000-7000-8000-000000000000' and i.tenant_id = l.tenant_id;
insert into public.modifier_group (tenant_id, id, name) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000006001', 'Salsas'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000006002', 'Extras');
insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000001001', 'f5000000-0000-7000-8000-000000006001'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000001002', 'f5000000-0000-7000-8000-000000006001'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000001003', 'f5000000-0000-7000-8000-000000006002');
insert into public.prep_station (tenant_id, id, location_id, name) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-000000005001', 'f5000000-0000-7000-8000-0000000000a1', 'Cocina');
insert into public.menu_item_location (tenant_id, location_id, menu_item_id, station_id) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1', 'f5000000-0000-7000-8000-000000001001', 'f5000000-0000-7000-8000-000000005001');

-- modifier groups -------------------------------------------------------------------------------------
select pg_temp.mark();
update public.modifier_group set is_active = false where id = 'f5000000-0000-7000-8000-000000006001';
select is(pg_temp.pages(),
  'modifier_group:6001:gone,menu_item:1001,menu_item:1002 | modifier_group:6001:gone,menu_item:1001,menu_item:1002',
  'archiving a group records it and the items that use it, at every location');
select pg_temp.mark();
update public.modifier_group set is_active = true where id = 'f5000000-0000-7000-8000-000000006001';
select is(pg_temp.pages(),
  'modifier_group:6001,menu_item:1001,menu_item:1002 | modifier_group:6001,menu_item:1001,menu_item:1002',
  'and so does bringing it back');
select pg_temp.mark();
update public.modifier_group set name = 'Salsas de la casa', max_select = 2 where id = 'f5000000-0000-7000-8000-000000006001';
select is(pg_temp.pages(), 'modifier_group:6001 | modifier_group:6001', 'any other change records the group alone');

-- stations ----------------------------------------------------------------------------------------------
select pg_temp.mark();
update public.prep_station set is_active = false where id = 'f5000000-0000-7000-8000-000000005001';
select is(pg_temp.pages(), 'station:5001:gone,menu_item:1001 | ',
  'archiving a station records it and the items that print there, at its location only');
select pg_temp.mark();
update public.prep_station set is_active = true where id = 'f5000000-0000-7000-8000-000000005001';
select is(pg_temp.pages(), 'station:5001,menu_item:1001 | ', 'and so does bringing it back');
select pg_temp.mark();
update public.prep_station set name = 'Cocina caliente' where id = 'f5000000-0000-7000-8000-000000005001';
select is(pg_temp.pages(), 'station:5001 | ', 'a rename records the station alone');

select * from finish();
rollback;
