-- TM-161. Layer: sync read. What a device at a location holds (the snapshot's catalog and
-- documents), what a pull answers after a cursor (each thing once, oldest first, tombstones for
-- what left the location), and the catalog changes the database records by itself
-- (docs/tamal/03-api-contract.md section 5.5; 02-data-model.md section 3.3 "Sync numbers").
-- The catalog triggers run at the commit; here every statement ends as a commit would, so each
-- change is recorded where it is made.
begin;
select * from no_plan();
set constraints all immediate;
set local app.today = '2026-12-03';  -- which prices are in effect

-- A fresh tenant with two locations, and another tenant. Ids end in a short readable code.
insert into public.tenant (id, name) values
  ('f1000000-0000-7000-8000-000000000000', 'Sync'), ('f2000000-0000-7000-8000-000000000000', 'Otro');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City'),
  ('f2000000-0000-7000-8000-000000000000', 'f2000000-0000-7000-8000-0000000000a1', 'Ajena', 'America/Mexico_City');

-- what a device at a location holds, as "type:code" in a fixed order
create function pg_temp.members(loc uuid) returns text language sql as $$
  select coalesce(string_agg(m.entity_type || ':' || right(m.entity_id::text, 4), ',' order by m.entity_type, right(m.entity_id::text, 4)), '')
  from app.pos_sync_members('f1000000-0000-7000-8000-000000000000', loc) m $$;
create function pg_temp.head(loc uuid) returns bigint language sql as $$
  select app.sync_head('f1000000-0000-7000-8000-000000000000', loc) $$;
-- the change rows of a location after a number, oldest first
create function pg_temp.feed(loc uuid, after bigint) returns text language sql as $$
  select coalesce(string_agg(c.entity_type || ':' || right(c.entity_id::text, 4), ',' order by c.seq), '')
  from public.sync_change c where c.tenant_id = 'f1000000-0000-7000-8000-000000000000' and c.location_id = loc and c.seq > after $$;
-- one page of a pull, up to the head: "type:code", ":gone" for a tombstone
create function pg_temp.page(loc uuid, after bigint, lim int) returns text language sql as $$
  select coalesce(string_agg(p.entity_type || ':' || right(p.entity_id::text, 4) || case when p.present then '' else ':gone' end, ',' order by p.seq), '')
  from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', loc, after, app.sync_head('f1000000-0000-7000-8000-000000000000', loc), lim) p $$;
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

-- The catalog ----------------------------------------------------------------------------------------
insert into public.menu_category (tenant_id, id, name, location_id, is_active) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000c001', 'Tacos', null, true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000c002', 'Viejos', null, false),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000c003', 'Solo en Dos', 'f1000000-0000-7000-8000-0000000000a2', true);
insert into public.menu_item (tenant_id, id, name, category_id, kind, is_active) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000001001', 'Pastor', 'f1000000-0000-7000-8000-00000000c001', 'dish', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000001002', 'Suadero', 'f1000000-0000-7000-8000-00000000c001', 'dish', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000001003', 'Archivado', 'f1000000-0000-7000-8000-00000000c001', 'dish', false),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000001004', 'Extra queso', 'f1000000-0000-7000-8000-00000000c001', 'modifier', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000001005', 'Sin categoria', null, 'dish', true);
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-000000001001', 2800, '2026-01-01'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a2', 'f1000000-0000-7000-8000-000000001001', 3000, '2026-01-01'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a2', 'f1000000-0000-7000-8000-000000001002', 2600, '2026-01-01'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-000000001003', 2800, '2026-01-01'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-000000001004', 500, '2026-01-01'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-000000001005', 900, '2026-01-01');
insert into public.prep_station (tenant_id, id, location_id, name, is_active) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000005001', 'f1000000-0000-7000-8000-0000000000a1', 'Cocina', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000005002', 'f1000000-0000-7000-8000-0000000000a1', 'Vieja', false),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000005003', 'f1000000-0000-7000-8000-0000000000a2', 'Barra', true);
insert into public.menu_item_location (tenant_id, location_id, menu_item_id, station_id) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-000000001001', 'f1000000-0000-7000-8000-000000005001');
insert into public.modifier_group (tenant_id, id, name, is_active) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000006001', 'Salsas', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000006002', 'Viejo', false);
insert into public.modifier_option (tenant_id, id, group_id, name) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000006101', 'f1000000-0000-7000-8000-000000006001', 'Verde');
insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000001001', 'f1000000-0000-7000-8000-000000006001');
insert into public.dining_area (tenant_id, id, location_id, name, is_active) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000a001', 'f1000000-0000-7000-8000-0000000000a1', 'Terraza', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000a002', 'f1000000-0000-7000-8000-0000000000a1', 'Cerrada', false);
insert into public.dining_table (tenant_id, id, location_id, area_id, label, is_active) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000007001', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-00000000a001', '1', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000007002', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-00000000a001', '2', false);
insert into public.staff (tenant_id, id, display_name, pos_role, is_active) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e001', 'Ana', 'waiter', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e002', 'Beto', 'waiter', false),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e003', 'Importado', null, true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e004', 'Dora', 'cashier', true),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e005', 'Sin sucursal', 'cashier', true);
insert into public.staff_location (tenant_id, staff_id, location_id) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e001', 'f1000000-0000-7000-8000-0000000000a1'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e002', 'f1000000-0000-7000-8000-0000000000a1'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e003', 'f1000000-0000-7000-8000-0000000000a1'),
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000e004', 'f1000000-0000-7000-8000-0000000000a2');

-- membership -----------------------------------------------------------------------------------------
select is(pg_temp.members('f1000000-0000-7000-8000-0000000000a1'),
  'area:a001,menu_category:c001,menu_item:1001,modifier_group:6001,staff:e001,station:5001,table:7001',
  'a device holds the active catalog of its location: no archived row, no item without a price here, no imported modifier or item without a category, nobody inactive, without a POS role or not linked here');
select is(pg_temp.members('f1000000-0000-7000-8000-0000000000a2'),
  'menu_category:c001,menu_category:c003,menu_item:1001,menu_item:1002,modifier_group:6001,staff:e004,station:5003',
  'another location holds its own floor, stations and people, the shared menu, and what is only of that location');
select is((select count(*) from app.pos_sync_members('f1000000-0000-7000-8000-000000000000', 'f2000000-0000-7000-8000-0000000000a1')), 0::bigint,
  'a location of another tenant holds nothing of this one');
select is((select string_agg(entity_type || ':' || right(entity_id::text, 4), ',' order by entity_type)
           from app.pos_sync_members('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1',
                                     array['f1000000-0000-7000-8000-000000001001', 'f1000000-0000-7000-8000-000000001003', 'f1000000-0000-7000-8000-000000007001']::uuid[])),
  'menu_item:1001,table:7001', 'asked about some ids, it answers which of them are held');

-- the database recorded the catalog it was given ------------------------------------------------------
select is((select count(distinct entity_type || entity_id::text) from public.sync_change
           where location_id = 'f1000000-0000-7000-8000-0000000000a1'
             and (entity_type, entity_id) in (select m.entity_type, m.entity_id from app.pos_sync_members('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1') m)),
  (select count(*) from app.pos_sync_members('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1')),
  'every row written is in the change feed of its location, without the writer calling anything');

-- each catalog table records the right thing at the right locations --------------------------------------
create temp table mark (loc text primary key, at bigint);
create function pg_temp.mark() returns void language sql as $$
  delete from mark;
  insert into mark select 'a1', app.sync_head('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1');
  insert into mark select 'a2', app.sync_head('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a2') $$;
create function pg_temp.since(loc text) returns text language sql as $$
  select pg_temp.feed(case loc when 'a1' then 'f1000000-0000-7000-8000-0000000000a1' else 'f1000000-0000-7000-8000-0000000000a2' end::uuid,
                      (select at from mark where mark.loc = since.loc)) $$;

select pg_temp.mark();
update public.dining_table set seats = 4 where id = 'f1000000-0000-7000-8000-000000007001';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'table:7001 | ', 'a table records itself at its location only');

select pg_temp.mark();
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-000000001002', 2500, '2026-01-01');
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'menu_item:1002 | ', 'a price records its item at the price''s location');
select ok(pg_temp.members('f1000000-0000-7000-8000-0000000000a1') like '%menu_item:1002%', 'and with a price here the item is held here');

select pg_temp.mark();
update public.menu_item_location set is_available = false where menu_item_id = 'f1000000-0000-7000-8000-000000001001';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'menu_item:1001 | ', 'an item sold out at one location is recorded there');

select pg_temp.mark();
update public.menu_item set name = 'Pastor con pina' where id = 'f1000000-0000-7000-8000-000000001001';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'menu_item:1001 | menu_item:1001', 'a menu item is the tenant''s: recorded at every location');

select pg_temp.mark();
update public.modifier_option set price_delta = 500 where id = 'f1000000-0000-7000-8000-000000006101';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'modifier_group:6001 | modifier_group:6001', 'an option records its group');

insert into public.ingredient (tenant_id, id, name, base_unit) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000008001', 'Salsa verde', 'g');
select pg_temp.mark();
insert into public.modifier_option_effect (tenant_id, option_id, ingredient_id, qty_delta) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000006101', 'f1000000-0000-7000-8000-000000008001', 30);
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'modifier_group:6001 | modifier_group:6001', 'what an option does to the recipe records its group too');

select pg_temp.mark();
delete from public.menu_item_modifier_group where menu_item_id = 'f1000000-0000-7000-8000-000000001001';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'menu_item:1001 | menu_item:1001', 'unlinking a group records the item');

select pg_temp.mark();
update public.staff set display_name = 'Ana Maria' where id = 'f1000000-0000-7000-8000-00000000e001';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'staff:e001 | ', 'a person is recorded at the locations they are linked to');

select pg_temp.mark();
update public.prep_station set name = 'Cocina caliente' where id = 'f1000000-0000-7000-8000-000000005001';
update public.dining_area set name = 'Terraza alta' where id = 'f1000000-0000-7000-8000-00000000a001';
update public.menu_category set sort_order = 2 where id = 'f1000000-0000-7000-8000-00000000c001';
update public.modifier_group set max_select = 2 where id = 'f1000000-0000-7000-8000-000000006001';
select is(pg_temp.since('a1'), 'station:5001,area:a001,menu_category:c001,modifier_group:6001', 'stations, areas, categories and groups record themselves');

select pg_temp.mark();
update public.dining_table set location_id = 'f1000000-0000-7000-8000-0000000000a2', area_id = null where false;
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), ' | ', 'a statement that writes no row records nothing');

select pg_temp.mark();
update public.menu_item set location_id = 'f1000000-0000-7000-8000-0000000000a2' where id = 'f1000000-0000-7000-8000-000000001002';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'menu_item:1002 | menu_item:1002', 'an item moved to one location is recorded at every location');
select ok(pg_temp.members('f1000000-0000-7000-8000-0000000000a1') not like '%menu_item:1002%', 'and leaves the others');
update public.menu_item set location_id = null where id = 'f1000000-0000-7000-8000-000000001002';

-- the change of the location and of the settings were already recorded by their own triggers
select pg_temp.mark();
update public.location set name = 'Uno Centro' where id = 'f1000000-0000-7000-8000-0000000000a1';
update public.tenant set settings = '{"default_tax_rate": "0.16"}' where id = 'f1000000-0000-7000-8000-000000000000';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'location:00a1,settings:0000 | settings:0000', 'the location and the settings are in the same feed');

select throws_ok($$select app.record_sync_change('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'mesa', gen_random_uuid())$$,
  '23514', null, 'the feed only takes the kinds of things a pull sends');

-- what a row hangs on ------------------------------------------------------------------------------
-- An item is held only while its category, and every category above it, is held, and while it
-- has a price in effect here today; a table only while its area is active. Archiving a category or
-- an area records what hangs on it, so an old cursor drops them as a fresh snapshot does.
-- A pull page from the mark, sorted: "type:code", ":gone" for a tombstone.
create function pg_temp.page_since(loc text) returns text language sql as $$
  select coalesce(string_agg(p.entity_type || ':' || right(p.entity_id::text, 4) || case when p.present then '' else ':gone' end, ','
                             order by p.entity_type, right(p.entity_id::text, 4)), '')
  from (select case page_since.loc when 'a1' then 'f1000000-0000-7000-8000-0000000000a1' else 'f1000000-0000-7000-8000-0000000000a2' end::uuid as id) l,
       app.pos_sync_page('f1000000-0000-7000-8000-000000000000', l.id, (select at from mark where mark.loc = page_since.loc),
                         app.sync_head('f1000000-0000-7000-8000-000000000000', l.id), 1000) p $$;

insert into public.menu_category (tenant_id, id, name, parent_id) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-00000000c004', 'De guisado', 'f1000000-0000-7000-8000-00000000c001');
insert into public.menu_item (tenant_id, id, name, category_id, kind) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000001006', 'Chicharron', 'f1000000-0000-7000-8000-00000000c004', 'dish');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-000000001006', 2500, '2026-01-01');
select is(pg_temp.members('f1000000-0000-7000-8000-0000000000a1'),
  'area:a001,menu_category:c001,menu_category:c004,menu_item:1001,menu_item:1002,menu_item:1006,modifier_group:6001,staff:e001,station:5001,table:7001',
  'a category under a held one is held, with its items');

select pg_temp.mark();
update public.menu_category set is_active = false where id = 'f1000000-0000-7000-8000-00000000c001';
select is(pg_temp.members('f1000000-0000-7000-8000-0000000000a1'), 'area:a001,modifier_group:6001,staff:e001,station:5001,table:7001',
  'with its category archived no item of it is held, nor a category under it');
select is(pg_temp.page_since('a1') || ' | ' || pg_temp.page_since('a2'),
  'menu_category:c001:gone,menu_category:c004:gone,menu_item:1001:gone,menu_item:1002:gone,menu_item:1003:gone,menu_item:1004:gone,menu_item:1006:gone'
  || ' | menu_category:c001:gone,menu_category:c004:gone,menu_item:1001:gone,menu_item:1002:gone,menu_item:1003:gone,menu_item:1004:gone,menu_item:1006:gone',
  'archiving a category records it, the categories under it and their items at every location: a pull sends them as tombstones');
select pg_temp.mark();
update public.menu_category set is_active = true where id = 'f1000000-0000-7000-8000-00000000c001';
select is(pg_temp.page_since('a1'),
  'menu_category:c001,menu_category:c004,menu_item:1001,menu_item:1002,menu_item:1003:gone,menu_item:1004:gone,menu_item:1006',
  'brought back, they are sent again');

select pg_temp.mark();
update public.menu_category set parent_id = 'f1000000-0000-7000-8000-00000000c002' where id = 'f1000000-0000-7000-8000-00000000c004';
select is(pg_temp.page_since('a1'), 'menu_category:c004:gone,menu_item:1006:gone', 'a category moved under an archived one leaves, with its items');
update public.menu_category set parent_id = 'f1000000-0000-7000-8000-00000000c001' where id = 'f1000000-0000-7000-8000-00000000c004';

select pg_temp.mark();
update public.dining_area set is_active = false where id = 'f1000000-0000-7000-8000-00000000a001';
select ok(pg_temp.members('f1000000-0000-7000-8000-0000000000a1') not like '%table:%', 'no table of an archived area is held');
select is(pg_temp.page_since('a1') || ' | ' || pg_temp.page_since('a2'), 'area:a001:gone,table:7001:gone,table:7002:gone | ',
  'archiving an area records its tables at its location: a pull sends them as tombstones');
update public.dining_area set is_active = true where id = 'f1000000-0000-7000-8000-00000000a001';

insert into public.menu_item (tenant_id, id, name, category_id, kind) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000001007', 'Pozole', 'f1000000-0000-7000-8000-00000000c001', 'dish');
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-000000001007', 3500, '2026-12-04');
select ok(pg_temp.members('f1000000-0000-7000-8000-0000000000a1') not like '%menu_item:1007%', 'an item whose only price here starts tomorrow is not held yet');
set local app.today = '2026-12-04';
select ok(pg_temp.members('f1000000-0000-7000-8000-0000000000a1') like '%menu_item:1007%', 'and is held from that day');
set local app.today = '2026-12-03';
select pg_temp.mark();
update public.menu_item_price set effective_to = '2026-11-30'
  where menu_item_id = 'f1000000-0000-7000-8000-000000001002' and location_id = 'f1000000-0000-7000-8000-0000000000a1';
select is(pg_temp.page_since('a1') || ' | ' || pg_temp.page_since('a2'), 'menu_item:1002:gone | ',
  'an item whose price here ended is not held here: a tombstone at that location only');
update public.menu_item_price set effective_to = null
  where menu_item_id = 'f1000000-0000-7000-8000-000000001002' and location_id = 'f1000000-0000-7000-8000-0000000000a1';

-- MenuItem.has_recipe: a recipe records its item at every location
select pg_temp.mark();
insert into public.recipe (tenant_id, id, menu_item_id, recipe_version) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000009001', 'f1000000-0000-7000-8000-000000001001', 1);
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'menu_item:1001 | menu_item:1001', 'a recipe for an item records the item everywhere');
select pg_temp.mark();
update public.recipe set status = 'confirmed' where id = 'f1000000-0000-7000-8000-000000009001';
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), 'menu_item:1001 | menu_item:1001', 'and so does a change to it');
select pg_temp.mark();
insert into public.recipe (tenant_id, produces_ingredient_id, recipe_version) values
  ('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-000000008001', 1);
select is(pg_temp.since('a1') || ' | ' || pg_temp.since('a2'), ' | ', 'a recipe for a prepared ingredient records nothing');

-- one page of a pull ---------------------------------------------------------------------------------
-- From here location a1 changes: a page from the mark answers each thing once, at its last change.
select pg_temp.mark();
update public.dining_table set seats = 6 where id = 'f1000000-0000-7000-8000-000000007001';
update public.menu_item set name = 'Pastor' where id = 'f1000000-0000-7000-8000-000000001001';
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at)
  values ('f1000000-0000-7000-8000-00000000d001', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', '2026-12-03', 'A-0001', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now());
update public.dining_table set seats = 8 where id = 'f1000000-0000-7000-8000-000000007001';
update public.dining_table set is_active = false where id = 'f1000000-0000-7000-8000-000000007001';
delete from public.staff_location where staff_id = 'f1000000-0000-7000-8000-00000000e001';
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at)
  values ('f1000000-0000-7000-8000-00000000d009', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a2', '2026-12-03', 'B-0001', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now());

select is(pg_temp.page('f1000000-0000-7000-8000-0000000000a1', (select at from mark where loc = 'a1'), 100),
  'menu_item:1001,order:d001,table:7001:gone,staff:e001:gone',
  'each thing once at its last change, oldest first; an archived table and a person unlinked from here are tombstones; nothing of another location');
select is(pg_temp.page('f1000000-0000-7000-8000-0000000000a1', (select at from mark where loc = 'a1'), 2),
  'menu_item:1001,order:d001', 'a page holds at most the limit');
select is(pg_temp.page('f1000000-0000-7000-8000-0000000000a1',
                       (select max(p.seq) from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', (select at from mark where loc = 'a1'), pg_temp.head('f1000000-0000-7000-8000-0000000000a1'), 2) p), 100),
  'table:7001:gone,staff:e001:gone', 'and the next page starts after the last thing sent');
select is(pg_temp.page('f1000000-0000-7000-8000-0000000000a2', (select at from mark where loc = 'a2'), 100),
  'menu_item:1001,order:d009', 'the other location pulls the shared menu item and its own order');
select is((select string_agg(right(p.entity_id::text, 4), ',' order by p.seq)
           from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', (select at from mark where loc = 'a1'), (select at from mark where loc = 'a1') + 2, 100) p),
  '7001,1001', 'nothing above the head it is given is answered');
select is((select count(*) from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', pg_temp.head('f1000000-0000-7000-8000-0000000000a1'), pg_temp.head('f1000000-0000-7000-8000-0000000000a1'), 100)),
  0::bigint, 'a pull from the head answers nothing');
select is((select count(*) from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f2000000-0000-7000-8000-0000000000a1', 0, 1000000, 100)), 0::bigint,
  'a location of another tenant answers nothing of this one');
select throws_ok($$select * from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 0, 10, 0)$$, '22023', null, 'a page holds at least one thing');
select throws_ok($$select * from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', -1, 10, 10)$$, '22023', null, 'a cursor is never below 0');
select throws_ok($$select * from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 0, 10, null)$$, '22023', null, 'and a page has a limit');

-- the documents of a snapshot ------------------------------------------------------------------------
insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at) values
  ('f1000000-0000-7000-8000-00000000b001', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', gen_random_uuid(), '2026-12-03', now(), gen_random_uuid(), 50000, now());
insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, status, closed_at, closed_by, counted_cash, device_expected_cash, client_updated_at) values
  ('f1000000-0000-7000-8000-00000000b002', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', gen_random_uuid(), '2026-12-02', now() - interval '1 day', gen_random_uuid(), 50000, 'closed', now() - interval '12 hours', gen_random_uuid(), 50000, 50000, now());
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at, status, closed_at, cancelled_at) values
  ('f1000000-0000-7000-8000-00000000d002', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', '2026-12-03', 'A-0002', 'counter', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 'closed', now(), null),
  ('f1000000-0000-7000-8000-00000000d003', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', '2026-12-02', 'A-0003', 'counter', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 'closed', now(), null),
  ('f1000000-0000-7000-8000-00000000d004', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', '2026-12-03', 'A-0004', 'counter', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 'cancelled', null, now()),
  ('f1000000-0000-7000-8000-00000000d005', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', '2026-12-03', 'A-0005', 'counter', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 'closed', now(), null);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values
  ('f1000000-0000-7000-8000-00000000ce02', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-00000000d002', 1),
  ('f1000000-0000-7000-8000-00000000ce03', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-00000000d003', 1);
insert into public.pos_payment (id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, created_at_device, created_by, device_id) values
  (gen_random_uuid(), 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-00000000d002', 'f1000000-0000-7000-8000-00000000ce02', 'f1000000-0000-7000-8000-00000000b001', 'cash', 2800, now(), gen_random_uuid(), gen_random_uuid()),
  (gen_random_uuid(), 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-00000000d003', 'f1000000-0000-7000-8000-00000000ce03', 'f1000000-0000-7000-8000-00000000b002', 'cash', 2800, now(), gen_random_uuid(), gen_random_uuid());
insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, device_id) values
  ('f1000000-0000-7000-8000-00000000ca01', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-00000000b001', 'cash_in', 1000, 'cambio', now(), gen_random_uuid(), gen_random_uuid()),
  ('f1000000-0000-7000-8000-00000000ca02', 'f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 'f1000000-0000-7000-8000-00000000b002', 'cash_in', 1000, 'cambio', now(), gen_random_uuid(), gen_random_uuid());

select is((select string_agg(d.part || ':' || right(d.entity_id::text, 4), ',' order by d.part, right(d.entity_id::text, 4))
           from app.pos_snapshot_documents('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1') d),
  'cash_movements:ca01,open_orders:d001,open_shifts:b001,shift_orders:d002',
  'a snapshot carries the open orders and shifts, the orders paid in an open shift, and its cash movements; nothing of a closed shift, no courtesy, no cancelled order without payment');
select is((select string_agg(d.part || ':' || right(d.entity_id::text, 4), ',')
           from app.pos_snapshot_documents('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a2') d),
  'open_orders:d009', 'another location carries its own');
select is((select count(*) from app.pos_snapshot_documents('f2000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1')), 0::bigint,
  'a tenant that is not the location''s gets nothing');
select is((select string_agg(p.entity_type || ':' || right(p.entity_id::text, 4), ',' order by p.entity_type, right(p.entity_id::text, 4))
           from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', (select at from mark where loc = 'a1'), pg_temp.head('f1000000-0000-7000-8000-0000000000a1'), 100) p
           where p.entity_type in ('order', 'shift', 'cash_movement')),
  'cash_movement:ca01,cash_movement:ca02,order:d001,order:d002,order:d003,order:d004,order:d005,shift:b001,shift:b002',
  'a pull carries every order, shift and cash movement that changed, open or not, once');
select ok((select bool_and(p.seq = o.change_seq)
           from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', (select at from mark where loc = 'a1'), pg_temp.head('f1000000-0000-7000-8000-0000000000a1'), 100) p
           join public.pos_order o on o.id = p.entity_id),
  'an order whose checks or payments were written comes at its last number');

-- dropping old change rows ---------------------------------------------------------------------------
select is(app.sync_floor('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1'), 0::bigint, 'nothing pruned: every cursor is answered');
select ok(app.prune_sync_changes('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', (select at from mark where loc = 'a1')) > 0, 'old change rows can be dropped');
select is(app.sync_floor('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1'), (select at from mark where loc = 'a1'), 'and the floor rises to where they stopped');
select is(pg_temp.feed('f1000000-0000-7000-8000-0000000000a1', 0), pg_temp.feed('f1000000-0000-7000-8000-0000000000a1', (select at from mark where loc = 'a1')), 'only the rows above it are left');
select is(app.prune_sync_changes('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 1), 0::bigint, 'pruning below the floor drops nothing');
select is(app.sync_floor('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1'), (select at from mark where loc = 'a1'), 'and the floor stays');
select throws_ok($$select app.prune_sync_changes('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', app.sync_head('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1') + 1)$$,
  '22023', null, 'nothing is pruned past the head');
select throws_ok($$update public.sync_counter set pruned_through = 0 where location_id = 'f1000000-0000-7000-8000-0000000000a1'$$, '42501', 'sync_counter.pruned_through never goes back', 'the floor never goes back');
select is(app.sync_floor('f1000000-0000-7000-8000-000000000000', 'f2000000-0000-7000-8000-0000000000a1'), 0::bigint, 'a pair that is not a location has no floor');

-- who may run what -----------------------------------------------------------------------------------
select ok(has_function_privilege('service_role', 'app.pos_sync_members(uuid, uuid, uuid[])', 'execute')
          and has_function_privilege('service_role', 'app.pos_snapshot_documents(uuid, uuid)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sync_page(uuid, uuid, bigint, bigint, int)', 'execute')
          and has_function_privilege('service_role', 'app.sync_floor(uuid, uuid)', 'execute')
          and has_function_privilege('service_role', 'app.prune_sync_changes(uuid, uuid, bigint)', 'execute'),
          'the backend reads the snapshot and the pull, and prunes');
select is((select string_agg(p.proname, ',' order by p.proname) from pg_proc p
           where p.pronamespace = 'app'::regnamespace
             and p.proname in ('pos_sync_members', 'pos_snapshot_documents', 'pos_sync_page', 'sync_floor', 'prune_sync_changes',
                               'record_catalog_change', 'guard_sync_floor', 'sync_entity_types')
             and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
          null, 'a session runs none of them');
select is(pg_temp.attempt('service_role', $$select * from app.pos_sync_page('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a1', 0, 100, 10)$$), 'OK', 'the backend pulls');
select is(pg_temp.attempt('service_role', $$select app.prune_sync_changes('f1000000-0000-7000-8000-000000000000', 'f1000000-0000-7000-8000-0000000000a2', 1)$$), 'OK', 'and prunes');
select is(pg_temp.attempt('service_role', $$update public.dining_table set seats = 2 where id = 'f1000000-0000-7000-8000-000000007002'$$), 'OK', 'a catalog write of the backend is recorded with its rights');

select * from finish();
rollback;
