-- TM-121, TM-246, TM-257, TM-265. Layer: integrity. Keys, checks and triggers of the POS tables (Tamal data model
-- section 3; merge rules of 03-api-contract section 5.1: what never changes, what
-- is set once and keeps the earliest, what has its own clock). Rows are written as postgres, the
-- way the backend's service role sees constraints (RLS bypassed).
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000002'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000002'''
\set B1 '''b1b1b1b1-0000-7000-8000-000000000001'''
\set U1 '''11111111-1111-4111-8111-111111111111'''

insert into public.tenant (id, name) values (:TA, 'Tenant A'), (:TB, 'Tenant B');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City'),
  (:TB, :B1, 'B uno', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U1, 'Laura');

-- runs a statement as a role and reports how it ended
create function pg_temp.attempt(r text, stmt text) returns text language plpgsql as $$
begin
  execute format('set local role %I', r);
  begin
    execute stmt;
    reset role;
    return 'OK';
  exception when others then
    reset role;
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $$;

-- existing tables --------------------------------------------------------------------------------
select is((select business_day_cutoff from public.location where id = :A1), '05:00'::time, 'a location closes its business day at 05:00 unless told otherwise');
select is((select receipt from public.location where id = :A1), '{}'::jsonb, 'a location starts with an empty receipt header');
select throws_ok($$update public.location set receipt = '[]' where id = 'a1a1a1a1-0000-7000-8000-000000000001'$$, '23514', null, 'the receipt header is an object');
select is((select array_agg(name) from public.location where business_day_cutoff <> '05:00' or receipt <> '{}'), array['Centro'], 'of the seeded locations only Centro has a receipt header (TM-124)');

insert into public.menu_category (id, tenant_id, name) values ('ca700000-0000-7000-8000-000000000001', :TA, 'Tacos');
select is((select sort_order::text || ':' || is_active::text from public.menu_category where id = 'ca700000-0000-7000-8000-000000000001'), '0:true', 'a category is active and unsorted by default');
insert into public.menu_item (id, tenant_id, name, kind) values
  ('1e000000-0000-7000-8000-000000000001', :TA, 'Taco al pastor', 'dish'), ('1e000000-0000-7000-8000-000000000002', :TA, 'Propina sugerida', 'other'),
  ('1e000000-0000-7000-8000-0000000000b1', :TB, 'Torta', 'dish');
select throws_ok($$update public.menu_item set short_name = repeat('x', 25) where id = '1e000000-0000-7000-8000-000000000001'$$, '23514', null, 'a short name has at most 24 characters');
select lives_ok($$update public.menu_item set short_name = repeat('x', 24), sku = 'TAC-01', sort_order = 3 where id = '1e000000-0000-7000-8000-000000000001'$$, 'short name, sku and sort order are stored');
select throws_ok($$update public.menu_item set sku = ' ' where id = '1e000000-0000-7000-8000-000000000001'$$, '23514', null, 'a blank sku is rejected (the new text columns got the not-blank check)');
select throws_ok($$update public.menu_item set short_name = E'\t' where id = '1e000000-0000-7000-8000-000000000001'$$, '23514', null, 'a blank short name is rejected');

-- staff and PINs ---------------------------------------------------------------------------------
insert into public.staff (id, tenant_id, display_name, role, pos_role) values
  ('57aff000-0000-7000-8000-000000000001', :TA, 'Ana', 'mesero', 'waiter'),
  ('57aff000-0000-7000-8000-000000000002', :TA, 'Luis', null, 'cashier'),
  ('57aff000-0000-7000-8000-000000000003', :TA, 'Marta', 'mesero', null),
  ('57aff000-0000-7000-8000-0000000000b1', :TB, 'Pepe', null, 'waiter');
select is((select is_active from public.staff where id = '57aff000-0000-7000-8000-000000000003'), true, 'staff are active by default');
select is((select role || '/' || coalesce(pos_role::text, '-') from public.staff where id = '57aff000-0000-7000-8000-000000000003'), 'mesero/-', 'an imported person keeps the free-text role and has no POS role');
-- TM-265: the server keeps the pin key, sealed, with how the PIN was made; never a PIN, never the bare key
select throws_ok($$update public.staff set pin_key_sealed = decode(repeat('ab', 61), 'hex') where id = '57aff000-0000-7000-8000-000000000001'$$,
  '23514', 'new row for relation "staff" violates check constraint "staff_pin_complete"', 'a PIN is whole or absent');
select throws_ok($$update public.staff set pin_salt = decode(repeat('01', 16), 'hex'), pin_key_sealed = decode(repeat('ab', 61), 'hex'), pin_iterations = 200000 where id = '57aff000-0000-7000-8000-000000000001'$$, '23514', null, 'how many digits it has is part of it');
select throws_ok($$update public.staff set pin_salt = decode(repeat('01', 16), 'hex'), pin_key_sealed = decode(repeat('ab', 61), 'hex'), pin_iterations = 99999, pin_digits = 4 where id = '57aff000-0000-7000-8000-000000000001'$$, '23514', null, 'fewer than 100,000 iterations is refused');
select throws_ok($$update public.staff set pin_salt = decode(repeat('01', 16), 'hex'), pin_key_sealed = decode(repeat('ab', 61), 'hex'), pin_iterations = 5000001, pin_digits = 4 where id = '57aff000-0000-7000-8000-000000000001'$$, '23514', null, 'more than 5,000,000 too');
select throws_ok($$update public.staff set pin_salt = decode(repeat('01', 16), 'hex'), pin_key_sealed = decode(repeat('ab', 61), 'hex'), pin_iterations = 200000, pin_digits = 3 where id = '57aff000-0000-7000-8000-000000000001'$$, '23514', null, 'a PIN has at least 4 digits');
select throws_ok($$update public.staff set pin_salt = decode(repeat('01', 16), 'hex'), pin_key_sealed = decode(repeat('ab', 61), 'hex'), pin_iterations = 200000, pin_digits = 7 where id = '57aff000-0000-7000-8000-000000000001'$$, '23514', null, 'and at most 6');
select throws_ok($$update public.staff set pin_salt = decode(repeat('01', 15), 'hex'), pin_key_sealed = decode(repeat('ab', 61), 'hex'), pin_iterations = 200000, pin_digits = 4 where id = '57aff000-0000-7000-8000-000000000001'$$, '23514', null, 'a salt has at least 16 bytes');
select throws_ok($$update public.staff set pin_salt = decode(repeat('01', 16), 'hex'), pin_key_sealed = decode(repeat('ab', 32), 'hex'), pin_iterations = 200000, pin_digits = 4 where id = '57aff000-0000-7000-8000-000000000001'$$,
  '23514', 'new row for relation "staff" violates check constraint "staff_pin_key_is_sealed"', 'a pin key of 32 bytes is the bare key: it is stored sealed, which is longer');
select lives_ok($$update public.staff set pin_salt = decode(repeat('01', 16), 'hex'), pin_key_sealed = decode(repeat('ab', 61), 'hex'), pin_iterations = 100000, pin_digits = 4 where id = '57aff000-0000-7000-8000-000000000001'$$, 'a whole PIN is stored: salt, sealed key, iterations, digits');
select lives_ok($$update public.staff set pin_iterations = 5000000, pin_digits = 6 where id = '57aff000-0000-7000-8000-000000000001'$$, 'six digits and the most iterations');
select lives_ok($$update public.staff set pin_salt = null, pin_key_sealed = null, pin_iterations = null, pin_digits = null where id = '57aff000-0000-7000-8000-000000000002'$$, 'a person with no PIN has none of it');
select lives_ok($$update public.staff set user_id = '11111111-1111-4111-8111-111111111111' where id = '57aff000-0000-7000-8000-000000000001'$$, 'a staff member can be a login');
select throws_ok($$update public.staff set user_id = '11111111-1111-4111-8111-111111111111' where id = '57aff000-0000-7000-8000-000000000002'$$, '23505', null, 'a login is one staff member per tenant');
select lives_ok($$update public.staff set user_id = '11111111-1111-4111-8111-111111111111' where id = '57aff000-0000-7000-8000-0000000000b1'$$, 'the same login can be staff in another tenant');
select throws_ok($$update public.staff set user_id = gen_random_uuid() where id = '57aff000-0000-7000-8000-000000000002'$$, '23503', null, 'a login must exist');

insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values
  (:TA, '57aff000-0000-7000-8000-000000000001', :A1, '\xaa'), (:TA, '57aff000-0000-7000-8000-000000000001', :A2, '\xa2');
select throws_ok($$insert into public.staff_location (tenant_id, staff_id, location_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001')$$,
  '23505', null, 'a person is linked to a location once');
select throws_ok($$insert into public.staff_location (tenant_id, staff_id, location_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-0000000000b1', 'a1a1a1a1-0000-7000-8000-000000000001')$$,
  '23503', null, 'staff of another tenant cannot be linked');
select throws_ok($$insert into public.staff_location (tenant_id, staff_id, location_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001')$$,
  '23503', null, 'a location of another tenant cannot be linked');
select throws_ok($$insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', 'a1a1a1a1-0000-7000-8000-000000000001', '\xaa')$$,
  '23505', 'duplicate key value violates unique constraint "staff_location_pin_key"', 'two active people of a location cannot share a PIN');
select lives_ok($$insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', 'a2a2a2a2-0000-7000-8000-000000000002', '\xaa')$$,
  'the same value in another location is fine');
select lives_ok($$insert into public.staff_location (tenant_id, staff_id, location_id, staff_is_active) values ('aaaaaaaa-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000002', 'a1a1a1a1-0000-7000-8000-000000000001', false)$$,
  'someone without a PIN lookup collides with nobody');
select is((select staff_is_active from public.staff_location where staff_id = '57aff000-0000-7000-8000-000000000002' and location_id = :A1), true,
          'staff_is_active is taken from staff, whatever the writer sends');
-- archiving Ana frees her PIN at Centro; Luis takes it; Ana cannot come back with it
update public.staff set is_active = false where id = '57aff000-0000-7000-8000-000000000001';
select is((select count(*) from public.staff_location where staff_id = '57aff000-0000-7000-8000-000000000001' and not staff_is_active), 2::bigint, 'archiving a person marks every link');
select lives_ok($$update public.staff_location set pin_lookup = '\xaa' where staff_id = '57aff000-0000-7000-8000-000000000002' and location_id = 'a1a1a1a1-0000-7000-8000-000000000001'$$,
  'the PIN of an archived person can be taken');
select throws_ok($$update public.staff set is_active = true where id = '57aff000-0000-7000-8000-000000000001'$$,
  '23505', 'duplicate key value violates unique constraint "staff_location_pin_key"', 'a person whose PIN was taken meanwhile cannot be re-activated with it');
-- writing the mirror directly changes nothing: the trigger puts the value of staff back
update public.staff_location set staff_is_active = true where staff_id = '57aff000-0000-7000-8000-000000000001';
select is((select count(*) from public.staff_location where staff_id = '57aff000-0000-7000-8000-000000000001' and staff_is_active), 0::bigint, 'the mirror cannot be written by hand');
update public.staff_location set pin_lookup = null where staff_id = '57aff000-0000-7000-8000-000000000001' and location_id = :A1;
select lives_ok($$update public.staff set is_active = true where id = '57aff000-0000-7000-8000-000000000001'$$, 'without the taken PIN the person comes back');
select is((select count(*) from public.staff_location where staff_id = '57aff000-0000-7000-8000-000000000001' and staff_is_active), 2::bigint, 're-activating marks every link again');

-- stations, floor, modifiers ---------------------------------------------------------------------
insert into public.prep_station (id, tenant_id, location_id, name) values
  ('57a70000-0000-7000-8000-0000000000a1', :TA, :A1, 'Cocina'), ('57a70000-0000-7000-8000-0000000000a2', :TA, :A2, 'Cocina'),
  ('57a70000-0000-7000-8000-0000000000b1', :TB, :B1, 'Cocina');
select is((select kind::text || ':' || is_active::text from public.prep_station where id = '57a70000-0000-7000-8000-0000000000a1'), 'kitchen:true', 'a station is an active kitchen by default');
select lives_ok($$insert into public.menu_item_location (tenant_id, location_id, menu_item_id, station_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '1e000000-0000-7000-8000-000000000001', '57a70000-0000-7000-8000-0000000000a1')$$,
  'an item is routed to a station of the same location');
select lives_ok($$insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002', '1e000000-0000-7000-8000-000000000001', false)$$,
  'the same item is sold out in another location, with no station');
select throws_ok($$insert into public.menu_item_location (tenant_id, location_id, menu_item_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '1e000000-0000-7000-8000-000000000001')$$,
  '23505', null, 'one row per item and location');
select throws_ok($$update public.menu_item_location set station_id = '57a70000-0000-7000-8000-0000000000a1' where location_id = 'a2a2a2a2-0000-7000-8000-000000000002'$$,
  '23503', null, 'an item cannot print at a station of another location');
select throws_ok($$insert into public.menu_item_location (tenant_id, location_id, menu_item_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '1e000000-0000-7000-8000-0000000000b1')$$,
  '23503', null, 'an item of another tenant is rejected');

insert into public.dining_area (id, tenant_id, location_id, name) values
  ('a7ea0000-0000-7000-8000-0000000000a1', :TA, :A1, 'Salón'), ('a7ea0000-0000-7000-8000-0000000000a2', :TA, :A2, 'Terraza');
insert into public.dining_table (id, tenant_id, location_id, area_id, label, seats) values
  ('7ab1e000-0000-7000-8000-000000000001', :TA, :A1, 'a7ea0000-0000-7000-8000-0000000000a1', '12', 4);
select throws_ok($$insert into public.dining_table (tenant_id, location_id, area_id, label) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'a7ea0000-0000-7000-8000-0000000000a2', '1')$$,
  '23503', null, 'a table is in the location of its area');
select throws_ok($$insert into public.dining_table (tenant_id, location_id, area_id, label) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'a7ea0000-0000-7000-8000-0000000000a1', '12')$$,
  '23505', null, 'two active tables of an area cannot share a label');
select throws_ok($$insert into public.dining_table (tenant_id, location_id, area_id, label) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'a7ea0000-0000-7000-8000-0000000000a1', repeat('1', 21))$$,
  '23514', null, 'a label has at most 20 characters');
select throws_ok($$insert into public.dining_table (tenant_id, location_id, area_id, label, seats) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'a7ea0000-0000-7000-8000-0000000000a1', '13', 0)$$,
  '23514', null, 'a table has at least one seat, or says nothing');
update public.dining_table set is_active = false where id = '7ab1e000-0000-7000-8000-000000000001';
select lives_ok($$insert into public.dining_table (tenant_id, location_id, area_id, label) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'a7ea0000-0000-7000-8000-0000000000a1', '12')$$,
  'an archived table frees its label');

insert into public.modifier_group (id, tenant_id, name) values ('60d00000-0000-7000-8000-000000000001', :TA, 'Salsa');
select is((select min_select::text || '..' || max_select::text from public.modifier_group where id = '60d00000-0000-7000-8000-000000000001'), '0..1', 'a group is optional and single-choice by default');
select throws_ok($$update public.modifier_group set min_select = 2 where id = '60d00000-0000-7000-8000-000000000001'$$, '23514', null, 'min_select cannot exceed max_select');
select throws_ok($$update public.modifier_group set max_select = 0 where id = '60d00000-0000-7000-8000-000000000001'$$, '23514', null, 'max_select is at least 1');
select throws_ok($$update public.modifier_group set min_select = -1 where id = '60d00000-0000-7000-8000-000000000001'$$, '23514', null, 'min_select is not negative');
select lives_ok($$update public.modifier_group set min_select = 1, max_select = 3 where id = '60d00000-0000-7000-8000-000000000001'$$, 'a required group with up to three choices');
insert into public.modifier_option (id, tenant_id, group_id, name, price_delta) values
  ('0b710000-0000-7000-8000-000000000001', :TA, '60d00000-0000-7000-8000-000000000001', 'Sin cebolla', -100);
insert into public.ingredient (id, tenant_id, name, base_unit) values
  ('16ed0000-0000-7000-8000-0000000000a1', :TA, 'Cebolla', 'g'), ('16ed0000-0000-7000-8000-0000000000b1', :TB, 'Cebolla', 'g');
select lives_ok($$insert into public.modifier_option_effect (tenant_id, option_id, ingredient_id, qty_delta) values ('aaaaaaaa-0000-7000-8000-000000000001', '0b710000-0000-7000-8000-000000000001', '16ed0000-0000-7000-8000-0000000000a1', -15)$$,
  'an option can take an ingredient out of the recipe');
select throws_ok($$insert into public.modifier_option_effect (tenant_id, option_id, ingredient_id, qty_delta) values ('aaaaaaaa-0000-7000-8000-000000000001', '0b710000-0000-7000-8000-000000000001', '16ed0000-0000-7000-8000-0000000000a1', 5)$$,
  '23505', null, 'one effect per option and ingredient');
select throws_ok($$update public.modifier_option_effect set qty_delta = 0$$, '23514', null, 'an effect of zero is not an effect');
select throws_ok($$insert into public.modifier_option_effect (tenant_id, option_id, ingredient_id, qty_delta) values ('aaaaaaaa-0000-7000-8000-000000000001', '0b710000-0000-7000-8000-000000000001', '16ed0000-0000-7000-8000-0000000000b1', 1)$$,
  '23503', null, 'an ingredient of another tenant is rejected');
select lives_ok($$insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '1e000000-0000-7000-8000-000000000001', '60d00000-0000-7000-8000-000000000001')$$, 'a group hangs from an item');
select throws_ok($$insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '1e000000-0000-7000-8000-000000000001', '60d00000-0000-7000-8000-000000000001')$$, '23505', null, 'once');
select throws_ok($$insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id) values ('aaaaaaaa-0000-7000-8000-000000000001', '1e000000-0000-7000-8000-0000000000b1', '60d00000-0000-7000-8000-000000000001')$$, '23503', null, 'not from an item of another tenant');

-- devices and pairing codes --------------------------------------------------------------------------
create function pg_temp.h(x text) returns text language sql as $$ select encode(sha256(x::bytea), 'hex') $$;
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('de71ce00-0000-7000-8000-0000000000a1', :TA, :A1, 'Caja 1', 'ios', '1.0.0', 'A', pg_temp.h('token-a1'), :U1);
select is((select id from public.pos_device where name = 'Caja 1'), 'de71ce00-0000-7000-8000-0000000000a1'::uuid, 'a device keeps the id it generated');
select throws_ok($$insert into public.pos_device (tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'Caja 2', 'android', '1.0.0', 'A', pg_temp.h('token-a2'), '11111111-1111-4111-8111-111111111111')$$,
  '23505', null, 'a folio prefix is unique in a location');
update public.pos_device set revoked_at = now() where id = 'de71ce00-0000-7000-8000-0000000000a1';
select throws_ok($$insert into public.pos_device (tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'Caja 2', 'android', '1.0.0', 'A', pg_temp.h('token-a2'), '11111111-1111-4111-8111-111111111111')$$,
  '23505', null, 'and is not reused after its device is un-paired');
select lives_ok($$insert into public.pos_device (tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002', 'Caja 1', 'web', '1.0.0', 'A', pg_temp.h('token-a2'), '11111111-1111-4111-8111-111111111111')$$,
  'the same prefix in another location is fine');
select throws_ok($$insert into public.pos_device (tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values ('bbbbbbbb-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001', 'Caja 1', 'web', '1.0.0', 'A', pg_temp.h('token-a1'), '11111111-1111-4111-8111-111111111111')$$,
  '23505', null, 'a token hash is unique across tenants (the backend finds the device by it)');
select throws_ok($$insert into public.pos_device (tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'Caja 3', 'web', '1.0.0', 'b-1', pg_temp.h('token-a3'), '11111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'a folio prefix is 1 to 6 capitals or digits');
select throws_ok($$insert into public.pos_device (tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'Caja 3', 'web', '1.0.0', 'C', 'the-token-itself', '11111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'the token is stored as a SHA-256 hash, never as itself');
select throws_ok($$insert into public.pos_device (tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'Caja 3', 'web', '1.0.0', 'C', pg_temp.h('token-a3'), gen_random_uuid())$$,
  '23503', null, 'whoever paired it must be a user');

insert into public.device_pairing_code (id, tenant_id, location_id, code_hash, expires_at, created_by, device_name) values
  ('c0de0000-0000-7000-8000-000000000001', :TA, :A1, pg_temp.h('123456'), now() + interval '10 minutes', :U1, 'Caja');
select throws_ok($$insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name) values ('bbbbbbbb-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001', pg_temp.h('123456'), now() + interval '10 minutes', '11111111-1111-4111-8111-111111111111', 'Caja')$$,
  '23505', null, 'a code that can still be used is unique across tenants');
-- TM-265: a used code remembers its device, which can pair with it again until it expires
select throws_ok($$update public.device_pairing_code set used_at = now() where id = 'c0de0000-0000-7000-8000-000000000001'$$,
  '23514', 'new row for relation "device_pairing_code" violates check constraint "device_pairing_code_used_by_device"', 'a used code says which device used it');
select throws_ok($$update public.device_pairing_code set device_id = 'de71ce00-0000-7000-8000-0000000000a1' where id = 'c0de0000-0000-7000-8000-000000000001'$$, '23514', null, 'and only a used code names a device');
select throws_ok($$update public.device_pairing_code set used_at = now(), device_id = gen_random_uuid() where id = 'c0de0000-0000-7000-8000-000000000001'$$, '23503', null, 'the device is one that was paired');
select lives_ok($$update public.device_pairing_code set used_at = now(), device_id = 'de71ce00-0000-7000-8000-0000000000a1' where id = 'c0de0000-0000-7000-8000-000000000001'$$, 'a code is used by one device');
select is((select count(*) from public.device_pairing_code where code_hash = pg_temp.h('123456') and device_id = 'de71ce00-0000-7000-8000-0000000000a1' and expires_at > now()), 1::bigint,
          'the same device finds its code again while it has not expired (a lost answer costs nothing)');
select throws_ok($$insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name) values ('bbbbbbbb-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001', pg_temp.h('123456'), now() + interval '10 minutes', '11111111-1111-4111-8111-111111111111', 'Caja')$$,
  '23505', 'duplicate key value violates unique constraint "device_pairing_code_code_key"', 'a used code is still alive for its device, so its digits are not issued again');
select lives_ok($$delete from public.device_pairing_code where id = 'c0de0000-0000-7000-8000-000000000001'$$, 'the backend deletes a code once it has expired');
select lives_ok($$insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name) values ('bbbbbbbb-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001', pg_temp.h('123456'), now() + interval '10 minutes', '11111111-1111-4111-8111-111111111111', 'Caja')$$,
  'and then the same digits can be issued again');
-- TM-265: of a device's verifier key the database keeps only the salt it is derived from
select is((select count(*) from public.pos_device where octet_length(verifier_key_salt) <> 32 or verifier_key_version <> 1), 0::bigint, 'every device has a salt of 32 bytes, of the first version of the secret');
select is((select count(distinct verifier_key_salt) from public.pos_device), (select count(*) from public.pos_device), 'each device its own');
create temp table salt_before as select verifier_key_salt as salt from public.pos_device where id = 'de71ce00-0000-7000-8000-0000000000a1';
update public.pos_device set token_hash = pg_temp.h('token-a1-again') where id = 'de71ce00-0000-7000-8000-0000000000a1';
select is((select verifier_key_salt from public.pos_device where id = 'de71ce00-0000-7000-8000-0000000000a1'), (select salt from salt_before), 'the same code again gives a new token and keeps the salt: the same verifier key');
update public.pos_device set verifier_key_salt = default, revoked_at = null where id = 'de71ce00-0000-7000-8000-0000000000a1';
select isnt((select verifier_key_salt from public.pos_device where id = 'de71ce00-0000-7000-8000-0000000000a1'), (select salt from salt_before), 'a new pairing takes a new salt: a new verifier key');
select throws_ok($$update public.pos_device set verifier_key_salt = '\x0102' where id = 'de71ce00-0000-7000-8000-0000000000a1'$$, '23514', null, 'a salt is 32 bytes');
select throws_ok($$update public.pos_device set verifier_key_version = 0 where id = 'de71ce00-0000-7000-8000-0000000000a1'$$, '23514', null, 'versions of the secret are counted from 1');
select is((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'pos_device' and column_name ~ 'verifier_key$|token$'), 0::bigint,
          'no column holds a verifier key or a token');

-- orders -------------------------------------------------------------------------------------------
-- An order as a device sends it: its own ids, and references to staff, a table and a device the
-- server has never seen (they are stored as sent; the merge flags them).
\set O1 '''0de70000-0000-7000-8000-000000000001'''
\set C1 '''c4ec0000-0000-7000-8000-000000000001'''
\set C2 '''c4ec0000-0000-7000-8000-000000000002'''
\set L1 '''11ae0000-0000-7000-8000-000000000001'''
\set P1 '''9a1d0000-0000-7000-8000-000000000001'''
\set S1 '''5a1f7000-0000-7000-8000-000000000001'''
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, table_id, client_updated_at, change_seq, total, paid)
  values (:O1, :TA, :A1, '2026-12-01', 'A-0001', 'counter', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 1, 5600, 2800);
select is((select status::text || '/' || split_mode::text || '/' || reopen_count::text from public.pos_order where id = :O1), 'open/none/0', 'an order starts open, unsplit and never reopened');
select is((select due from public.pos_order where id = :O1), 2800::bigint, 'due is total - paid');
select throws_ok($$update public.pos_order set due = 0 where id = '0de70000-0000-7000-8000-000000000001'$$, '428C9', null, 'due cannot be written');
select lives_ok($$update public.pos_order set paid = 6000 where id = '0de70000-0000-7000-8000-000000000001'$$, 'an overpayment is stored');
select is((select due from public.pos_order where id = :O1), -400::bigint, 'and due goes negative');
select is((select version from public.pos_order where id = :O1), 2, 'an order carries a version');
select throws_ok($$update public.pos_order set status = 'closed' where id = '0de70000-0000-7000-8000-000000000001'$$,
  '23514', 'new row for relation "pos_order" violates check constraint "pos_order_closed_has_time"', 'a closed order needs closed_at');
select throws_ok($$update public.pos_order set status = 'cancelled' where id = '0de70000-0000-7000-8000-000000000001'$$,
  '23514', 'new row for relation "pos_order" violates check constraint "pos_order_cancelled_has_time"', 'a cancelled order needs cancelled_at');
select lives_ok($$update public.pos_order set status = 'closed', closed_at = now() where id = '0de70000-0000-7000-8000-000000000001'$$, 'an order closes with its time');
select lives_ok($$update public.pos_order set status = 'open', reopen_count = 1 where id = '0de70000-0000-7000-8000-000000000001'$$, 'and reopens, keeping when it had closed');
select throws_ok($$insert into public.pos_order (tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '2026-12-01', repeat('9', 21), 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 2)$$,
  '23514', null, 'a folio has at most 20 characters');
-- TM-246: the header of an order never changes
select throws_ok($$update public.pos_order set folio = 'A-0009' where id = '0de70000-0000-7000-8000-000000000001'$$, '42501', 'pos_order.folio cannot change once written', 'the folio of an order is fixed');
select throws_ok($$update public.pos_order set business_date = '2026-12-02' where id = '0de70000-0000-7000-8000-000000000001'$$, '42501', 'pos_order.business_date cannot change once written', 'its business date is decided when it is first stored');
select throws_ok($$update public.pos_order set opened_at = now() + interval '1 hour' where id = '0de70000-0000-7000-8000-000000000001'$$, '42501', 'pos_order.opened_at cannot change once written', 'when it was opened is fixed');
select throws_ok($$update public.pos_order set opened_by = gen_random_uuid() where id = '0de70000-0000-7000-8000-000000000001'$$, '42501', 'pos_order.opened_by cannot change once written', 'who opened it is fixed');
select throws_ok($$update public.pos_order set device_id = gen_random_uuid() where id = '0de70000-0000-7000-8000-000000000001'$$, '42501', 'pos_order.device_id cannot change once written', 'the device that opened it is fixed');
select throws_ok($$update public.pos_order set location_id = 'a2a2a2a2-0000-7000-8000-000000000002' where id = '0de70000-0000-7000-8000-000000000001'$$, '42501', 'pos_order.location_id cannot change once written', 'an order never changes location');
select lives_ok($$update public.pos_order set folio = 'A-0001', business_date = '2026-12-01' where id = '0de70000-0000-7000-8000-000000000001'$$, 'writing the same header again is not a change');
-- TM-246: each fact that can change carries the clock of its own last change
select is((select num_nonnulls(table_changed_at, guests_changed_at, assigned_to_changed_at, note_changed_at, channel_changed_at, discount_changed_at, split_changed_at)
           from public.pos_order where id = '0de70000-0000-7000-8000-000000000001'), 0, 'an order starts with no clock: every fact is as it was created');
select lives_ok($$update public.pos_order set
    table_id = gen_random_uuid(), table_label = 'Terraza 4', table_changed_at = '2026-12-01T19:00:00Z',
    guests = 3, guests_changed_at = '2026-12-01T19:01:00Z',
    assigned_to = gen_random_uuid(), assigned_to_changed_at = '2026-12-01T19:02:00Z',
    note = 'sin prisa', note_changed_at = '2026-12-01T19:03:00Z',
    channel = 'dine_in', channel_changed_at = '2026-12-01T19:04:00Z',
    discount = '{"kind":"courtesy","reason_code":"owner_guest"}', discount_changed_at = '2026-12-01T19:05:00Z',
    split_mode = 'by_item', split_changed_at = '2026-12-01T19:06:00Z'
  where id = '0de70000-0000-7000-8000-000000000001'$$, 'the table, the guests, the waiter, the note, the channel, the discount and the split change, each with its clock');
select is((select array[table_changed_at, guests_changed_at, assigned_to_changed_at, note_changed_at, channel_changed_at, discount_changed_at, split_changed_at]
           from public.pos_order where id = '0de70000-0000-7000-8000-000000000001'),
          (select array_agg('2026-12-01T19:00:00Z'::timestamptz + n * interval '1 minute' order by n) from generate_series(0, 6) n),
          'the seven clocks are stored');
select lives_ok($$update public.pos_order set note = null, note_changed_at = '2026-12-01T19:10:00Z', discount = null, discount_changed_at = '2026-12-01T19:11:00Z' where id = '0de70000-0000-7000-8000-000000000001'$$,
  'removing a note or a discount moves its clock too');
-- TM-246: the flags are the contract's
select lives_ok($$update public.pos_order set flags = array['duplicate_folio', 'sync_conflict'] where id = '0de70000-0000-7000-8000-000000000001'$$, 'duplicate_folio and sync_conflict are stored');
select throws_ok($$update public.pos_order set flags = array['made_up'] where id = '0de70000-0000-7000-8000-000000000001'$$,
  '23514', 'new row for relation "pos_order" violates check constraint "pos_order_flags_known"', 'a flag the contract does not have is refused');
select throws_ok($$update public.pos_order set flags = array[null]::text[] where id = '0de70000-0000-7000-8000-000000000001'$$, '23514', null, 'a null is not a flag');
select is(pg_temp.attempt('service_role', $$update public.pos_order set flags = array['clock_skew', 'sync_conflict'] where id = '0de70000-0000-7000-8000-000000000001'$$), 'OK', 'the backend writes flags (it may run the check)');
select throws_ok($$update public.pos_order set guests = 0 where id = '0de70000-0000-7000-8000-000000000001'$$, '23514', null, 'guests is at least 1, or unknown');
select throws_ok($$update public.pos_order set total = -1 where id = '0de70000-0000-7000-8000-000000000001'$$, '23514', null, 'a total is not negative');
select throws_ok($$update public.pos_order set discount = '[]' where id = '0de70000-0000-7000-8000-000000000001'$$, '23514', null, 'a discount is an object');
select lives_ok($$update public.pos_order set discount = '{"kind":"courtesy","reason_code":"owner_guest"}', flags = array['totals_mismatch'] where id = '0de70000-0000-7000-8000-000000000001'$$, 'a discount and a flag are stored');
select lives_ok($$insert into public.pos_order (tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '2026-12-01', 'A-0001', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 2)$$,
  'a repeated folio on the same day is stored: the sale happened');
select throws_ok($$insert into public.pos_order (tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'b1b1b1b1-0000-7000-8000-000000000001', '2026-12-01', 'A-0002', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 2)$$,
  '23503', null, 'an order cannot name a location of another tenant');
select throws_ok($$insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
  values ('0de70000-0000-7000-8000-000000000001', 'bbbbbbbb-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001', '2026-12-01', 'B-0001', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 1)$$,
  '23505', null, 'an id another tenant already used is refused, not merged');
select throws_ok($$update public.pos_order set tenant_id = 'bbbbbbbb-0000-7000-8000-000000000002' where id = '0de70000-0000-7000-8000-000000000001'$$, '42501', 'tenant_id is immutable', 'an order never changes tenant');

-- checks
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values (:C1, :TA, :A1, :O1, 1), (:C2, :TA, :A1, :O1, 2);
select throws_ok($$insert into public.pos_check (tenant_id, location_id, order_id, seq) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 2)$$,
  '23505', null, 'a check number is unique in its order');
select throws_ok($$insert into public.pos_check (tenant_id, location_id, order_id, seq) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002', '0de70000-0000-7000-8000-000000000001', 3)$$,
  '23503', null, 'a check is in the location of its order');
select throws_ok($$insert into public.pos_check (tenant_id, location_id, order_id, seq) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 0)$$,
  '23514', null, 'checks are numbered from 1');
select throws_ok($$update public.pos_check set equal_part = 1 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23514', null, 'an equal part needs its total of parts');
select throws_ok($$update public.pos_check set equal_parts = 2 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23514', null, 'and a total of parts needs the part');
select throws_ok($$update public.pos_check set equal_part = 3, equal_parts = 2 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23514', null, 'part 3 of 2 is refused');
select throws_ok($$update public.pos_check set equal_part = 1, equal_parts = 1 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23514', null, 'a split has at least 2 parts');
select lives_ok($$update public.pos_check set equal_part = 1, equal_parts = 2, total = 2800, paid = 2800, status = 'paid' where id = 'c4ec0000-0000-7000-8000-000000000001'$$, 'part 1 of 2, paid');
select is((select due from public.pos_check where id = :C1), 0::bigint, 'a check has its own due');
select throws_ok($$update public.pos_check set seq = 2 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23505', null, 'renumbering collides when checked at once');
set constraints public.pos_check_seq_key deferred;
update public.pos_check set seq = 2 where id = :C1;
update public.pos_check set seq = 1 where id = :C2;
set constraints public.pos_check_seq_key immediate;
select is((select string_agg(seq::text, ',' order by id) from public.pos_check where order_id = :O1), '2,1', 'a merge can renumber the checks of an order in one transaction');
-- TM-246: a check the last split leaves out stays while something points at it
select is((select bool_and(in_split) from public.pos_check where order_id = '0de70000-0000-7000-8000-000000000001'), true, 'a check is in the split unless the server says otherwise');
select lives_ok($$update public.pos_check set in_split = false, seq = 3, status = 'open' where id = 'c4ec0000-0000-7000-8000-000000000002'$$, 'the server takes a check out of the split and gives it the next free number');
select lives_ok($$update public.pos_check set in_split = true, seq = 1 where id = 'c4ec0000-0000-7000-8000-000000000002'$$, 'and a later split can bring it back');
insert into public.pos_check (id, tenant_id, location_id, order_id, seq, label, in_split) values ('c4ec0000-0000-7000-8000-000000000003', 'aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 3, 'Niños', false);
select throws_ok($$update public.pos_check set label = 'Adultos' where id = 'c4ec0000-0000-7000-8000-000000000003'$$, '42501', 'pos_check.label cannot change once written', 'the label of a check is fixed when it is created');
select throws_ok($$update public.pos_check set label = null where id = 'c4ec0000-0000-7000-8000-000000000003'$$, '42501', null, 'it cannot be removed either');
select throws_ok($$update public.pos_check set label = 'Cuenta de Ana' where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '42501', null, 'nor given later to a check created without one');
select throws_ok($$update public.pos_check set order_id = '0de70000-0000-7000-8000-000000000002' where id = 'c4ec0000-0000-7000-8000-000000000003'$$, '42501', 'pos_check.order_id cannot change once written', 'a check never moves to another order');
select lives_ok($$update public.pos_check set label = 'Niños', fiscal_status = 'requested', total = 100 where id = 'c4ec0000-0000-7000-8000-000000000003'$$, 'the same label again, with what the server computes, is fine');
select lives_ok($$delete from public.pos_check where id = 'c4ec0000-0000-7000-8000-000000000003'$$, 'a check nothing points at leaves the order');

-- lines
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price, tax_rate, modifiers, created_at_device, created_by, device_id, gross, discount_total, net, tax)
  values (:L1, :TA, :A1, :O1, :C1, gen_random_uuid(), 'Taco al pastor', 2, 2800, 0.16,
          '[{"group_id":"60d00000-0000-7000-8000-000000000001","option_id":"0b710000-0000-7000-8000-000000000001","name":"Sin cebolla","price_delta":0,"qty":1}]',
          now(), gen_random_uuid(), gen_random_uuid(), 5600, 0, 5600, 772);
select pass('a line with a menu item the server does not know is stored');
create function pg_temp.line(overrides jsonb) returns text language plpgsql as $$
declare
  r public.pos_order_line;
begin
  select * into r from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001';
  r := jsonb_populate_record(r, jsonb_build_object('id', gen_random_uuid()) || overrides);
  begin
    insert into public.pos_order_line select r.*;
    return 'OK';
  exception when others then
    return 'ERR ' || sqlstate;
  end;
end $$;
select is(pg_temp.line('{}'), 'OK', 'a second line like the first');
select is(pg_temp.line('{"qty": 0}'), 'ERR 23514', 'a line has a quantity above 0');
select is(pg_temp.line('{"qty": 0.125}'), 'OK', 'a line can be a fraction (sold by weight)');
select is(pg_temp.line('{"price": -1}'), 'ERR 23514', 'a price is not negative');
select is(pg_temp.line('{"seat": 0}'), 'ERR 23514', 'seats are numbered from 1');
select is(pg_temp.line('{"name": " "}'), 'ERR 23514', 'a line needs a name with a visible character');
select is(pg_temp.line('{"modifiers": {}}'), 'ERR 23514', 'modifiers is a list');
select is(pg_temp.line('{"location_id": "a2a2a2a2-0000-7000-8000-000000000002"}'), 'ERR 23503', 'a line is in the location of its order');
select is(pg_temp.line('{"check_id": "c4ec0000-0000-7000-8000-0000000000ff"}'), 'ERR 23503', 'a line points at a check that exists');
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
  values ('0de70000-0000-7000-8000-000000000002', :TA, :A1, '2026-12-01', 'A-0002', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 3);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values ('c4ec0000-0000-7000-8000-000000000009', :TA, :A1, '0de70000-0000-7000-8000-000000000002', 1);
select is(pg_temp.line('{"check_id": "c4ec0000-0000-7000-8000-000000000009"}'), 'ERR 23503', 'a line points at a check of its own order');
select is(pg_temp.line('{"void_at": "2026-12-01T20:00:00Z"}'), 'ERR 23514', 'a void says who, why and whether it was prepared');
select is(pg_temp.line('{"void_reason_code": "mistake"}'), 'ERR 23514', 'void details without a void are refused');
select is(pg_temp.line('{"void_at": "2026-12-01T20:00:00Z", "void_by": "57aff000-0000-7000-8000-000000000001", "void_reason_code": "Mistake!", "void_was_prepared": false}'), 'ERR 23514', 'a reason code is lower case, digits and underscores');
select is(pg_temp.line('{"void_at": "2026-12-01T20:00:00Z", "void_by": "57aff000-0000-7000-8000-000000000001", "void_reason_code": "mistake", "void_was_prepared": false}'), 'OK', 'a line can arrive already voided');

-- what may change on a line (merge rules)
select throws_ok($$update public.pos_order_line set qty = 3 where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', 'pos_order_line.qty cannot change once written', 'the quantity of a line is fixed');
select throws_ok($$update public.pos_order_line set price = 1 where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', 'pos_order_line.price cannot change once written', 'its price is fixed');
select throws_ok($$update public.pos_order_line set menu_item_id = gen_random_uuid() where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', null, 'its item is fixed');
select throws_ok($$update public.pos_order_line set modifiers = '[]' where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', null, 'its modifiers are fixed');
select throws_ok($$update public.pos_order_line set name = 'Otro', note = 'x' where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', 'pos_order_line.name cannot change once written', 'its name and note are fixed');
select throws_ok($$update public.pos_order_line set created_by = gen_random_uuid() where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', null, 'who created it is fixed');
select lives_ok($$update public.pos_order_line set qty = 2.000000, name = 'Taco al pastor' where id = '11ae0000-0000-7000-8000-000000000001'$$, 'writing the same facts again is not a change');
-- TM-246: the check and the discount of a line each have a clock
select is((select num_nonnulls(check_changed_at, discount_changed_at) from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'), 0, 'a line starts with no clock');
select lives_ok($$update public.pos_order_line set check_id = 'c4ec0000-0000-7000-8000-000000000002', check_changed_at = '2026-12-01T19:00:00Z' where id = '11ae0000-0000-7000-8000-000000000001'$$, 'a line can move to another check of its order, with the clock of the move');
select lives_ok($$update public.pos_order_line set discount = '{"kind":"percent","percent":"10"}', discount_changed_at = '2026-12-01T19:01:00Z', discount_total = 560, net = 5040, tax = 695 where id = '11ae0000-0000-7000-8000-000000000001'$$,
  'its discount, the clock of the discount and its amounts can change');
select lives_ok($$update public.pos_order_line set discount = null, discount_changed_at = '2026-12-01T19:02:00Z', discount_total = 0, net = 5600, tax = 772 where id = '11ae0000-0000-7000-8000-000000000001'$$, 'removing the discount moves its clock too');
select is((select array[check_changed_at, discount_changed_at] from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'),
          array['2026-12-01T19:00:00Z', '2026-12-01T19:02:00Z']::timestamptz[], 'the two clocks are stored');
-- TM-246: set once, and the earliest stands. A later one is refused, an earlier one (it can
-- arrive later) replaces it, and nothing clears it.
select lives_ok($$update public.pos_order_line set sent_at = '2026-12-01T19:00:00Z' where id = '11ae0000-0000-7000-8000-000000000001'$$, 'a line is sent to its station');
select throws_ok($$update public.pos_order_line set sent_at = '2026-12-01T19:05:00Z' where id = '11ae0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_order_line.sent_at is kept: only an earlier one replaces it, and it is never cleared', 'a later send does not replace it');
select lives_ok($$update public.pos_order_line set sent_at = '2026-12-01T18:55:00Z' where id = '11ae0000-0000-7000-8000-000000000001'$$, 'an earlier send, arriving later, does');
select is((select sent_at from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'), '2026-12-01T18:55:00Z'::timestamptz, 'the earliest send stands');
select throws_ok($$update public.pos_order_line set sent_at = null where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', 'pos_order_line.sent_at is kept: only an earlier one replaces it, and it is never cleared', 'and a line cannot be un-sent');
select lives_ok($$update public.pos_order_line set void_at = '2026-12-01T19:10:00Z', void_by = '57aff000-0000-7000-8000-000000000001', void_reason_code = 'customer_changed_mind', void_was_prepared = true, net = 0, tax = 0 where id = '11ae0000-0000-7000-8000-000000000001'$$,
  'a line is voided, and keeps its gross');
select throws_ok($$update public.pos_order_line set void_at = '2026-12-01T19:20:00Z', void_by = '57aff000-0000-7000-8000-000000000002', void_reason_code = 'wrong_item', void_was_prepared = false where id = '11ae0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_order_line.void_at is kept: only an earlier one replaces it, and it is never cleared', 'a later void does not replace it');
select lives_ok($$update public.pos_order_line set void_at = '2026-12-01T19:05:00Z', void_by = '57aff000-0000-7000-8000-000000000002', void_authorized_by = '57aff000-0000-7000-8000-000000000001', void_reason_code = 'wrong_item', void_note = 'pidieron otra cosa', void_was_prepared = false where id = '11ae0000-0000-7000-8000-000000000001'$$,
  'an earlier void, arriving later, replaces the whole void');
select is((select void_at::text || ' ' || void_by::text || ' ' || void_reason_code || ' ' || void_note || ' ' || void_was_prepared::text from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'),
          '2026-12-01T19:05:00Z'::timestamptz::text || ' 57aff000-0000-7000-8000-000000000002 wrong_item pidieron otra cosa false', 'the earliest void stands, whole');
select lives_ok($$update public.pos_order_line set void_reason_code = 'other', void_note = null where id = '11ae0000-0000-7000-8000-000000000001'$$, 'two voids at the same instant: the merge picks one, the table takes either');
select throws_ok($$update public.pos_order_line set void_at = null, void_by = null, void_authorized_by = null, void_reason_code = null, void_was_prepared = null where id = '11ae0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_order_line.void_at is kept: only an earlier one replaces it, and it is never cleared', 'a void is never cleared');
select throws_ok($$update public.pos_order_line set void_at = '2026-12-01T19:04:00Z', qty = 1 where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', 'pos_order_line.qty cannot change once written', 'an earlier void does not open the facts of the line');
select is((select version from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'), 10, 'each accepted change raised the version');
select throws_ok($$delete from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'$$, '42501', 'pos_order_line rows are never deleted', 'a line is never deleted');
-- TM-265: the lines written above have their superseded_by key waiting for the commit; check it now, as a commit would
set constraints public.pos_order_line_superseded_by_fkey immediate;
-- TM-122: waste_entry.order_line_id references it, so Postgres refuses the truncate before the trigger
select throws_ok($$truncate public.pos_order_line$$, '0A000', null, 'nor all of them');
set constraints public.pos_order_line_superseded_by_fkey deferred;
select is(pg_temp.attempt('service_role', $$delete from public.pos_order_line$$), 'ERR 42501 pos_order_line rows are never deleted', 'not by the backend either');
select throws_ok($$delete from public.pos_check where id = 'c4ec0000-0000-7000-8000-000000000002'$$, '23503', null, 'a check that still has a line cannot be removed');

-- payments
insert into public.pos_payment (id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip, tendered, change, reference, created_at_device, created_by, device_id)
  values (:P1, :TA, :A1, :O1, :C1, :S1, 'cash', 2800, 200, 5000, 2000, null, now(), gen_random_uuid(), gen_random_uuid());
select pass('a payment is stored before its shift reaches the server');
create function pg_temp.pay(overrides jsonb) returns text language plpgsql as $$
declare
  r public.pos_payment;
begin
  select * into r from public.pos_payment where id = '9a1d0000-0000-7000-8000-000000000001';
  r := jsonb_populate_record(r, jsonb_build_object('id', gen_random_uuid()) || overrides);
  begin
    insert into public.pos_payment select r.*;
    return 'OK';
  exception when others then
    return 'ERR ' || sqlstate;
  end;
end $$;
select is(pg_temp.pay('{"method": "card", "tendered": null, "change": null, "reference": "4242"}'), 'OK', 'a card payment with its last digits');
select is(pg_temp.pay('{"amount": 0, "tip": 0, "tendered": null, "change": null}'), 'ERR 23514', 'a payment is above 0');
-- TM-2043: a tip added after the charge is its own payment, of its tip alone
select is(pg_temp.pay('{"method": "card", "amount": 0, "tip": 2150, "tendered": null, "change": null}'), 'OK', 'a tip-only payment has no amount and a tip');
select is(pg_temp.pay('{"amount": 0, "tip": 2150, "tendered": 2150, "change": 0}'), 'OK', 'a cash tip-only payment: what was handed over is the tip');
select is(pg_temp.pay('{"amount": -1, "tip": 2150, "tendered": null, "change": null}'), 'ERR 23514', 'an amount is never negative');
select is(pg_temp.pay('{"tip": -1}'), 'ERR 23514', 'a tip is not negative');
select is(pg_temp.pay('{"tendered": 4999}'), 'ERR 23514', 'tendered = amount + tip + change');
select is(pg_temp.pay('{"tendered": 3000, "change": null}'), 'OK', 'no change means zero change');
select is(pg_temp.pay(jsonb_build_object('reference', repeat('9', 41))), 'ERR 23514', 'a reference has at most 40 characters');
select is(pg_temp.pay('{"check_id": "c4ec0000-0000-7000-8000-000000000009"}'), 'ERR 23503', 'a payment is for a check of its order');
select is(pg_temp.pay('{"location_id": "a2a2a2a2-0000-7000-8000-000000000002"}'), 'ERR 23503', 'a payment is in the location of its order');
select is(pg_temp.pay('{"reversal_at": "2026-12-01T20:00:00Z"}'), 'ERR 23514', 'a reversal says who and why');
select is(pg_temp.pay('{"reversal_note": "x"}'), 'ERR 23514', 'reversal details without a reversal are refused');
select throws_ok($$update public.pos_payment set amount = 1 where id = '9a1d0000-0000-7000-8000-000000000001'$$, '42501', 'pos_payment.amount cannot change once written', 'a payment is never edited');
-- #867: a reference changes only to a mask of itself (same length, digits turned into `*`)
select throws_ok($$update public.pos_payment set reference = '**** 4242' where id = '9a1d0000-0000-7000-8000-000000000001'$$, '42501', 'pos_payment.reference cannot change once written', 'a payment with no reference never gets one');
savepoint masking;
insert into public.pos_payment (id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, reference, created_at_device, created_by, device_id)
  values ('9a1d0000-0000-7000-8000-0000000000a1', :TA, :A1, :O1, :C1, :S1, 'transfer', 100, '4242 4242 4242 4242', now(), gen_random_uuid(), gen_random_uuid());
select throws_ok($$update public.pos_payment set reference = '**** **** **** 424' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '42501', 'pos_payment.reference cannot change once written', '#867: a shorter reference is no mask');
select throws_ok($$update public.pos_payment set reference = '4242 4242 4242 4242 ' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '42501', null, 'nor a longer one');
select throws_ok($$update public.pos_payment set reference = '4242 4242 4242 9999' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '42501', null, 'nor other digits');
select throws_ok($$update public.pos_payment set reference = '4242*4242*4242*4242' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '42501', null, 'nor a mask over a space');
select throws_ok($$update public.pos_payment set reference = 'xxxx xxxx xxxx xxxx' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '42501', null, 'nor other characters');
select throws_ok($$update public.pos_payment set reference = null where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '42501', null, 'nor erasing it');
select lives_ok($$update public.pos_payment set reference = '**** **** **** 4242' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '#862: digits turned into * are a mask');
select lives_ok($$update public.pos_payment set reference = '**** **** **** 4242' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, 'and masking again is a no-op');
select throws_ok($$update public.pos_payment set reference = '4242 4242 4242 4242' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '42501', null, 'a mask is never undone');
select throws_ok($$update public.pos_payment set reference = '**** **** **** 9999' where id = '9a1d0000-0000-7000-8000-0000000000a1'$$, '42501', null, 'nor turned into other digits');
rollback to savepoint masking;
select throws_ok($$update public.pos_payment set method = 'card' where id = '9a1d0000-0000-7000-8000-000000000001'$$, '42501', null, 'not its method');
-- #858 (proposed): the manager's approval of a big tip, both columns or neither, fixed once written
select is(pg_temp.pay('{"tip_authorized_by": "57aff000-0000-7000-8000-000000000001", "tip_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}'), 'OK', 'a payment carries the approval of its tip: who, and the proof');
select is(pg_temp.pay('{"tip_authorized_by": "57aff000-0000-7000-8000-000000000001"}'), 'ERR 23514', 'a tip approver without a proof is refused');
select is(pg_temp.pay('{"tip_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}'), 'ERR 23514', 'a tip proof without who is refused');
select is(pg_temp.pay('{"tip_authorized_by": "57aff000-0000-7000-8000-000000000001", "tip_authorization_proof": "not a proof"}'), 'ERR 23514', 'the tip proof has the one spelling of a proof');
select throws_ok($$update public.pos_payment set tip_authorized_by = gen_random_uuid() where id = '9a1d0000-0000-7000-8000-000000000001'$$, '42501', null, 'not its tip approval');
select throws_ok($$update public.pos_payment set check_id = 'c4ec0000-0000-7000-8000-000000000002' where id = '9a1d0000-0000-7000-8000-000000000001'$$, '42501', null, 'not its check');
select throws_ok($$update public.pos_payment set shift_id = gen_random_uuid() where id = '9a1d0000-0000-7000-8000-000000000001'$$, '42501', null, 'not its shift');
select lives_ok($$update public.pos_payment set reversal_at = '2026-12-01T20:00:00Z', reversal_by = gen_random_uuid(), reversal_reason_code = 'wrong_method' where id = '9a1d0000-0000-7000-8000-000000000001'$$, 'a mistake is fixed with a reversal');
-- TM-246: the earliest reversal stands
select throws_ok($$update public.pos_payment set reversal_at = '2026-12-01T20:30:00Z', reversal_reason_code = 'duplicate' where id = '9a1d0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_payment.reversal_at is kept: only an earlier one replaces it, and it is never cleared', 'a later reversal does not replace it');
select lives_ok($$update public.pos_payment set reversal_at = '2026-12-01T19:50:00Z', reversal_by = gen_random_uuid(), reversal_authorized_by = gen_random_uuid(), reversal_reason_code = 'duplicate', reversal_note = 'cobrado dos veces' where id = '9a1d0000-0000-7000-8000-000000000001'$$,
  'an earlier reversal, arriving later, replaces the whole reversal');
select is((select reversal_at::text || ' ' || reversal_reason_code || ' ' || reversal_note from public.pos_payment where id = '9a1d0000-0000-7000-8000-000000000001'),
          '2026-12-01T19:50:00Z'::timestamptz::text || ' duplicate cobrado dos veces', 'the earliest reversal stands, whole');
select throws_ok($$update public.pos_payment set reversal_at = null, reversal_by = null, reversal_authorized_by = null, reversal_reason_code = null, reversal_note = null where id = '9a1d0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_payment.reversal_at is kept: only an earlier one replaces it, and it is never cleared', 'a reversal is never cleared');
select throws_ok($$update public.pos_payment set reversal_at = '2026-12-01T19:40:00Z', amount = 1 where id = '9a1d0000-0000-7000-8000-000000000001'$$, '42501', 'pos_payment.amount cannot change once written', 'an earlier reversal does not open the payment');
select throws_ok($$delete from public.pos_payment where id = '9a1d0000-0000-7000-8000-000000000001'$$, '42501', 'pos_payment rows are never deleted', 'a payment is never deleted');
select throws_ok($$truncate public.pos_payment$$, '42501', null, 'nor all of them');
select throws_ok($$delete from public.pos_check where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23503', null, 'a check that has a payment cannot be removed');
select throws_ok($$delete from public.pos_order where id = '0de70000-0000-7000-8000-000000000001'$$, '23503', null, 'nor an order that has checks');

-- the trail: append-only for every role
insert into public.pos_order_event (id, tenant_id, location_id, order_id, kind, at, by, device_id, data)
  values ('e7e70000-0000-7000-8000-000000000001', :TA, :A1, :O1, 'opened', now(), gen_random_uuid(), gen_random_uuid(), '{"guests": 2}');
select throws_ok($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002', '0de70000-0000-7000-8000-000000000001', 'sent', now(), gen_random_uuid(), gen_random_uuid())$$,
  '23503', null, 'an event is in the location of its order');
select throws_ok($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id, data) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 'sent', now(), gen_random_uuid(), gen_random_uuid(), '[]')$$,
  '23514', null, 'event data is an object');
select is(pg_temp.attempt('service_role', $$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 'reopened', now(), gen_random_uuid(), gen_random_uuid())$$),
  'OK', 'the backend appends to the trail');
select is(pg_temp.attempt('service_role', 'update public.pos_order_event set note = note'), 'ERR 42501 permission denied for table pos_order_event', 'the backend cannot update the trail (privilege)');
select is(pg_temp.attempt('service_role', 'delete from public.pos_order_event'), 'ERR 42501 permission denied for table pos_order_event', 'nor delete from it');
select is(pg_temp.attempt('service_role', 'truncate public.pos_order_event'), 'ERR 42501 permission denied for table pos_order_event', 'nor truncate it');
select is(pg_temp.attempt('postgres', 'update public.pos_order_event set note = note'), 'ERR 42501 pos_order_event is append-only', 'the owner role cannot update the trail (trigger)');
select is(pg_temp.attempt('postgres', 'delete from public.pos_order_event'), 'ERR 42501 pos_order_event is append-only', 'nor delete from it');
select is(pg_temp.attempt('postgres', 'truncate public.pos_order_event'), 'ERR 42501 pos_order_event is append-only', 'nor truncate it');

-- shifts and cash --------------------------------------------------------------------------------------
insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq)
  values (:S1, :TA, :A1, gen_random_uuid(), '2026-12-01', now(), gen_random_uuid(), 50000, now(), 4);
select is((select status from public.pos_shift where id = :S1), 'open'::app.shift_status, 'a shift starts open');
select throws_ok($$update public.pos_shift set counted_cash = 1 where id = '5a1f7000-0000-7000-8000-000000000001'$$, '23514', null, 'an open shift carries no count');
select throws_ok($$update public.pos_shift set status = 'closed' where id = '5a1f7000-0000-7000-8000-000000000001'$$, '23514', null, 'a closed shift needs its close');
select throws_ok($$update public.pos_shift set status = 'closed', closed_at = now(), closed_by = gen_random_uuid() where id = '5a1f7000-0000-7000-8000-000000000001'$$, '23514', null, 'a close needs the counted and the expected cash');
select throws_ok($$update public.pos_shift set opening_float = 1 where id = '5a1f7000-0000-7000-8000-000000000001'$$, '42501', 'pos_shift.opening_float cannot change once written', 'the opening float is fixed');
select throws_ok($$update public.pos_shift set opened_by = gen_random_uuid() where id = '5a1f7000-0000-7000-8000-000000000001'$$, '42501', null, 'who opened it is fixed');
select lives_ok($$update public.pos_shift set expected_cash = 52800, business_date = '2026-11-30', flags = array['business_date_adjusted'], change_seq = 5 where id = '5a1f7000-0000-7000-8000-000000000001'$$,
  'the server sets its expected cash, the business date and the flags');
select lives_ok($$update public.pos_shift set status = 'closed', closed_at = '2026-12-01T23:00:00Z', closed_by = gen_random_uuid(), counted = '[{"denomination":50000,"count":1}]', counted_cash = 52000, device_expected_cash = 52800, difference = -800, close_note = 'faltan 8 pesos' where id = '5a1f7000-0000-7000-8000-000000000001'$$,
  'a shift closes with its count');
-- TM-246: the earliest close stands
select throws_ok($$update public.pos_shift set closed_at = '2026-12-01T23:30:00Z', counted_cash = 52800 where id = '5a1f7000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_shift.closed_at is kept: only an earlier one replaces it, and it is never cleared', 'a later close does not replace it');
select lives_ok($$update public.pos_shift set closed_at = '2026-12-01T22:45:00Z', closed_by = gen_random_uuid(), counted = '[]', counted_cash = 52800, device_expected_cash = 52800, close_note = null where id = '5a1f7000-0000-7000-8000-000000000001'$$,
  'an earlier close, arriving later, replaces the whole close');
select is((select closed_at::text || ' ' || counted::text || ' ' || counted_cash::text || ' ' || coalesce(close_note, '-') || ' ' || status::text from public.pos_shift where id = '5a1f7000-0000-7000-8000-000000000001'),
          '2026-12-01T22:45:00Z'::timestamptz::text || ' [] 52800 - closed', 'the earliest close stands, whole');
select throws_ok($$update public.pos_shift set status = 'open', closed_at = null, closed_by = null, counted = null, counted_cash = null, device_expected_cash = null, close_note = null where id = '5a1f7000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_shift.closed_at is kept: only an earlier one replaces it, and it is never cleared', 'a closed shift does not reopen');
select throws_ok($$update public.pos_shift set closed_at = '2026-12-01T22:00:00Z', opening_float = 1 where id = '5a1f7000-0000-7000-8000-000000000001'$$, '42501', 'pos_shift.opening_float cannot change once written', 'an earlier close does not open the opening');
select throws_ok($$update public.pos_shift set flags = array['made_up'] where id = '5a1f7000-0000-7000-8000-000000000001'$$,
  '23514', 'new row for relation "pos_shift" violates check constraint "pos_shift_flags_known"', 'a shift takes only the contract''s flags');
select lives_ok($$update public.pos_shift set expected_cash = 53000, difference = -1000, flags = array_append(flags, 'shift_closed') where id = '5a1f7000-0000-7000-8000-000000000001'$$,
  'a payment that arrives after the close still moves the server''s expected cash');
select throws_ok($$insert into public.pos_shift (tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', gen_random_uuid(), '2026-12-01', now(), gen_random_uuid(), -1, now(), 1)$$, '23514', null, 'an opening float is not negative');

insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, device_id, change_seq)
  values ('ca540000-0000-7000-8000-000000000001', :TA, :A1, :S1, 'cash_out', 15000, 'ice', now(), gen_random_uuid(), gen_random_uuid(), 6);
create function pg_temp.move(k text, amount bigint, corrects uuid, reason text default 'ok') returns text language plpgsql as $$
begin
  insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, corrects_id, created_at_device, created_by, device_id, change_seq)
    values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', gen_random_uuid(), k::app.cash_movement_kind, amount, reason, corrects, now(), gen_random_uuid(), gen_random_uuid(), 7);
  return 'OK';
exception when others then
  return 'ERR ' || sqlstate;
end $$;
select is(pg_temp.move('cash_in', 100, null), 'OK', 'cash in, for a shift the server has not seen yet');
select is(pg_temp.move('withdrawal', 0, null), 'ERR 23514', 'a movement is above 0');
select is(pg_temp.move('cash_out', -100, null), 'ERR 23514', 'only a correction is negative');
select is(pg_temp.move('cash_out', 100, 'ca540000-0000-7000-8000-000000000001'), 'ERR 23514', 'only a correction points at another movement');
select is(pg_temp.move('correction', -5000, null), 'ERR 23514', 'a correction says what it corrects');
select is(pg_temp.move('correction', 0, 'ca540000-0000-7000-8000-000000000001'), 'ERR 23514', 'a correction of zero corrects nothing');
select is(pg_temp.move('correction', -5000, 'ca540000-0000-7000-8000-000000000001'), 'OK', 'a correction with its signed effect');
select is(pg_temp.move('correction', 5000, gen_random_uuid()), 'OK', 'a correction can arrive before what it corrects');
select is(pg_temp.move('cash_in', 100, null, 'Not A Code'), 'ERR 23514', 'a reason is a code');
-- TM-246: a cash movement keeps the flags it got when it arrived
select is((select flags from public.pos_cash_movement where id = 'ca540000-0000-7000-8000-000000000001'), '{}'::text[], 'a cash movement has no flag unless the server gives it one');
select lives_ok($$insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, device_id, change_seq, flags)
  values ('ca540000-0000-7000-8000-000000000002', 'aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '5a1f7000-0000-7000-8000-000000000001', 'cash_in', 500, 'ok', now(), gen_random_uuid(), gen_random_uuid(), 8, array['shift_closed', 'clock_skew'])$$,
  'a cash movement arrives with its flags');
select throws_ok($$insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, device_id, change_seq, flags)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '5a1f7000-0000-7000-8000-000000000001', 'cash_in', 500, 'ok', now(), gen_random_uuid(), gen_random_uuid(), 9, array['made_up'])$$,
  '23514', 'new row for relation "pos_cash_movement" violates check constraint "pos_cash_movement_flags_known"', 'a cash movement takes only the contract''s flags');
select is(pg_temp.attempt('postgres', $$update public.pos_cash_movement set flags = array['clock_skew'] where id = 'ca540000-0000-7000-8000-000000000001'$$),
  'ERR 42501 pos_cash_movement is append-only', 'flags are written when the movement arrives, never after');
select is(pg_temp.attempt('service_role', 'update public.pos_cash_movement set note = note'), 'ERR 42501 permission denied for table pos_cash_movement', 'the backend cannot update a cash movement (privilege)');
select is(pg_temp.attempt('service_role', 'delete from public.pos_cash_movement'), 'ERR 42501 permission denied for table pos_cash_movement', 'nor delete one');
select is(pg_temp.attempt('postgres', 'update public.pos_cash_movement set note = note'), 'ERR 42501 pos_cash_movement is append-only', 'the owner role cannot update a cash movement (trigger)');
select is(pg_temp.attempt('postgres', 'delete from public.pos_cash_movement'), 'ERR 42501 pos_cash_movement is append-only', 'nor delete one');
-- TM-122: expense.cash_movement_id references it, so Postgres refuses the truncate before the trigger
select is(pg_temp.attempt('postgres', 'truncate public.pos_cash_movement'), 'ERR 0A000 cannot truncate a table referenced in a foreign key constraint', 'nor truncate them');

-- TM-246: app.is_sync_flags holds the values of tamal_contracts.pos.SyncFlag
select is(app.sync_flags(), array['totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing', 'business_date_adjusted',
                                 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict', 'identity_unverified',
                                 'price_changed', 'reference_redacted', 'device_qr_fact', 'table_cash_cleared',
                                 'duplicate_hand_in', 'tip_not_theirs', 'tip_amount_mismatch', 'tip_paid_self',
                                 'hand_over_unverified', 'sold_out_sent', 'held_on_closed_bill'],
          'the list of flags can be read (a pytest compares it with the contract)');
select lives_ok($$update public.pos_order set flags = array['identity_unverified'] where id = '0de70000-0000-7000-8000-000000000001'$$, 'TM-265: an order nothing proves is flagged identity_unverified');
select is(app.is_sync_flags(app.sync_flags()), true, 'and it is the list the check uses');
select ok(has_function_privilege('service_role', 'app.sync_flags()', 'execute')
          and not has_function_privilege('authenticated', 'app.sync_flags()', 'execute'),
          'the backend reads the list (the check runs as the writer); a session does not');
select is(app.is_sync_flags('{}'), true, 'no flag is fine');
select is(app.is_sync_flags(array['totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing', 'business_date_adjusted',
                                  'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict']), true, 'the nine flags before identity_unverified');
select is(app.is_sync_flags(array['totals_mismatch', 'made_up']), false, 'one unknown value spoils the list');
select is(app.is_sync_flags(array['Totals_Mismatch']), false, 'flags are matched exactly');
select is(app.is_sync_flags(null), false, 'null is not a list of flags');
select ok(has_function_privilege('service_role', 'app.is_sync_flags(text[])', 'execute')
          and not has_function_privilege('authenticated', 'app.is_sync_flags(text[])', 'execute')
          and not has_function_privilege('anon', 'app.is_sync_flags(text[])', 'execute'),
          'only the backend (the one writer of flags) runs the check');
-- TM-257: printing fields, bounds, order events of printing --------------------------------------------
-- a line's short name: what a kitchen ticket prints, fixed like the rest of what a line is
select is(pg_temp.line('{"short_name": "Pastor"}'), 'OK', 'a line carries the short name of its item');
select is(pg_temp.line(jsonb_build_object('short_name', repeat('x', 24))), 'OK', 'a short name has up to 24 characters');
select is(pg_temp.line(jsonb_build_object('short_name', repeat('x', 25))), 'ERR 23514', 'and not 25');
select is(pg_temp.line('{"short_name": " "}'), 'ERR 23514', 'a blank short name is refused: no short name is null');
select is((select short_name from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'), null, 'a line sold without a short name has none');
select throws_ok($$update public.pos_order_line set short_name = 'Pastor' where id = '11ae0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_order_line.short_name cannot change once written', 'a short name is fixed when the line is written, also when it had none');
select throws_ok($$update public.pos_order_line set short_name = null where short_name = 'Pastor'$$, '42501', null, 'and cannot be taken away');
-- TM-760: whether the line was sold by weight, fixed like the rest of what a line is
select is(pg_temp.line('{"sold_by_weight": true}'), 'OK', 'a line carries that it was sold by weight');
select is(pg_temp.line('{"sold_by_weight": false}'), 'OK', 'or that it was a count');
select is((select sold_by_weight from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'), null,
  'a line written before the fact existed says nothing (null reads as: ask the menu)');
select throws_ok($$update public.pos_order_line set sold_by_weight = true where id = '11ae0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_order_line.sold_by_weight cannot change once written', 'it is fixed when the line is written, also when it had none');
select throws_ok($$update public.pos_order_line set sold_by_weight = null where sold_by_weight is true$$, '42501', null, 'and cannot be taken away');
-- TM-750 (proposed): the manager's approval of a price under the dish's floor, all three columns or none, fixed once written
select is(pg_temp.line('{"price_approved_at": "2026-12-01T20:00:00Z", "price_approved_by": "57aff000-0000-7000-8000-000000000001", "price_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}'), 'OK', 'a line carries the approval of its price: when, who, and the proof');
select is(pg_temp.line('{"price_approved_at": "2026-12-01T20:00:00Z"}'), 'ERR 23514', 'an approval without who and proof is refused');
select is(pg_temp.line('{"price_approved_by": "57aff000-0000-7000-8000-000000000001"}'), 'ERR 23514', 'a manager without a time and proof is refused');
select is(pg_temp.line('{"price_approved_at": "2026-12-01T20:00:00Z", "price_approved_by": "57aff000-0000-7000-8000-000000000001", "price_authorization_proof": "not a proof"}'), 'ERR 23514', 'the proof has the one spelling of a proof');
select is((select price_approved_at from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'), null, 'a line with no approval has none');
select throws_ok($$update public.pos_order_line set price_approved_by = '57aff000-0000-7000-8000-000000000002' where price_approved_at is not null$$,
  '42501', null, 'an approval is fixed once written');
-- #796 (proposed): the server's mark that it proved an approval; only on a line that has one
select is(pg_temp.line('{"price_approved_at": "2026-12-01T20:00:00Z", "price_approved_by": "57aff000-0000-7000-8000-000000000001", "price_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "price_approval_verified": true}'), 'OK', 'an approval the server proved is marked');
select is(pg_temp.line('{"price_approval_verified": true}'), 'ERR 23514', 'a line with no approval cannot be marked proved');
select is((select price_approval_verified from public.pos_order_line where id = '11ae0000-0000-7000-8000-000000000001'), false, 'a line is not marked unless the server proved it');
select throws_ok($$update public.pos_order_line set price_approval_verified = not price_approval_verified where price_approved_at is not null$$,
  '42501', null, 'the mark is fixed once written');
-- whole numbers that are not money stop at 9,999; a tax rate is never negative
select is(pg_temp.line('{"seat": 1}'), 'OK', 'seat 1');
select is(pg_temp.line('{"seat": 9999}'), 'OK', 'seat 9,999');
select is(pg_temp.line('{"seat": 10000}'), 'ERR 23514', 'no seat 10,000');
select is(pg_temp.line('{"tax_rate": 0}'), 'OK', 'a tax rate of zero');
select is(pg_temp.line('{"tax_rate": -0.0001}'), 'ERR 23514', 'no negative tax rate');
select lives_ok($$update public.pos_order set guests = 1 where id = '0de70000-0000-7000-8000-000000000001'$$, 'one guest');
select lives_ok($$update public.pos_order set guests = 9999 where id = '0de70000-0000-7000-8000-000000000001'$$, '9,999 guests');
select throws_ok($$update public.pos_order set guests = 10000 where id = '0de70000-0000-7000-8000-000000000001'$$, '23514', null, 'not 10,000 guests');
select lives_ok($$update public.pos_order set reopen_count = 0 where id = '0de70000-0000-7000-8000-000000000001'$$, 'never reopened');
select lives_ok($$update public.pos_order set reopen_count = 9999 where id = '0de70000-0000-7000-8000-000000000001'$$, 'reopened 9,999 times');
select throws_ok($$update public.pos_order set reopen_count = 10000 where id = '0de70000-0000-7000-8000-000000000001'$$, '23514', null, 'not 10,000 times');
select throws_ok($$update public.pos_order set reopen_count = -1 where id = '0de70000-0000-7000-8000-000000000001'$$, '23514', null, 'nor a negative number of times');
select lives_ok($$update public.pos_check set seq = 9999 where id = 'c4ec0000-0000-7000-8000-000000000002'$$, 'check number 9,999');
select throws_ok($$update public.pos_check set seq = 10000 where id = 'c4ec0000-0000-7000-8000-000000000002'$$, '23514', null, 'no check number 10,000');
select throws_ok($$update public.pos_check set seq = 0 where id = 'c4ec0000-0000-7000-8000-000000000002'$$, '23514', null, 'nor 0');
select lives_ok($$update public.pos_check set seq = 1 where id = 'c4ec0000-0000-7000-8000-000000000002'$$, 'check number 1');
select lives_ok($$update public.pos_check set equal_part = 1, equal_parts = 2 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, 'part 1 of 2');
select lives_ok($$update public.pos_check set equal_part = 9999, equal_parts = 9999 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, 'part 9,999 of 9,999');
select throws_ok($$update public.pos_check set equal_part = 1, equal_parts = 10000 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23514', null, 'no split in 10,000');
select throws_ok($$update public.pos_check set equal_part = 10000, equal_parts = 10000 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23514', null, 'no part 10,000');
select throws_ok($$update public.pos_check set equal_part = 0, equal_parts = 2 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23514', null, 'no part 0');
select throws_ok($$update public.pos_check set equal_part = 1, equal_parts = 1 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '23514', null, 'no split in 1');
-- gross is Totals.gross: total + discount, generated like due
select lives_ok($$update public.pos_order set total = 5040, discount_total = 560, paid = 5000 where id = '0de70000-0000-7000-8000-000000000001'$$, 'an order with a discount');
select is((select array[gross, due] from public.pos_order where id = '0de70000-0000-7000-8000-000000000001'), array[5600, 40]::bigint[], 'gross is total + discount, due is total - paid');
select throws_ok($$update public.pos_order set gross = 1 where id = '0de70000-0000-7000-8000-000000000001'$$, '428C9', null, 'gross cannot be written');
select lives_ok($$update public.pos_check set total = 2520, discount_total = 280, paid = 2520 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, 'a check with a discount');
select is((select array[gross, due] from public.pos_check where id = 'c4ec0000-0000-7000-8000-000000000001'), array[2800, 0]::bigint[], 'a check has its own gross');
select throws_ok($$update public.pos_check set gross = 1 where id = 'c4ec0000-0000-7000-8000-000000000001'$$, '428C9', null, 'which cannot be written either');
select is((select count(*) from public.pos_order where gross <> total + discount_total or due <> total - paid)
          + (select count(*) from public.pos_check where gross <> total + discount_total or due <> total - paid), 0::bigint,
          'on every order and check gross = total + discount and due = total - paid');
-- what happened to a ticket is part of the trail
select lives_ok($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id, data) values
  ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 'print_failed', now(), gen_random_uuid(), gen_random_uuid(), '{"ticket":"kitchen","printer":"Cocina","reason":"paper_out"}'),
  ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 'print_rerouted', now(), gen_random_uuid(), gen_random_uuid(), '{"ticket":"kitchen","printer":"Barra","from_printer":"Cocina"}'),
  ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 'reprinted', now(), gen_random_uuid(), gen_random_uuid(), '{"ticket":"receipt"}')$$,
  'a failed, a rerouted and a repeated ticket are events of the order');

-- TM-265: replaced lines, proofs, PIN sessions --------------------------------------------------------
-- a line that replaces another: what it replaces is part of what it is
select is(pg_temp.line('{"id": "11ae0000-0000-7000-8000-000000000002", "replaces_line_id": "11ae0000-0000-7000-8000-000000000001"}'), 'OK', 'a line names the line it replaces');
select is(pg_temp.line(jsonb_build_object('replaces_line_id', gen_random_uuid())), 'OK', 'also one the order does not have: it is stored as sent');
select throws_ok($$update public.pos_order_line set replaces_line_id = '11ae0000-0000-7000-8000-000000000002' where id = '11ae0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_order_line.replaces_line_id cannot change once written', 'what a line replaces is fixed, also when it replaced nothing');
select throws_ok($$update public.pos_order_line set replaces_line_id = null where id = '11ae0000-0000-7000-8000-000000000002'$$, '42501', null, 'and cannot be taken away');
-- superseded_by: computed by the server on every merge, so it comes and goes
select lives_ok($$update public.pos_order_line set superseded_by = '11ae0000-0000-7000-8000-000000000002' where id = '11ae0000-0000-7000-8000-000000000001'$$, 'the server marks the line that counts in its place');
select lives_ok($$update public.pos_order_line set superseded_by = null where id = '11ae0000-0000-7000-8000-000000000001'$$, 'and takes the mark back when a later merge says otherwise');
select throws_ok($$update public.pos_order_line set superseded_by = '11ae0000-0000-7000-8000-000000000001' where id = '11ae0000-0000-7000-8000-000000000001'$$,
  '23514', 'new row for relation "pos_order_line" violates check constraint "pos_order_line_superseded_by_other"', 'a line is not superseded by itself');
update public.pos_order_line set superseded_by = '11ae0000-0000-7000-8000-000000000003' where id = '11ae0000-0000-7000-8000-000000000001';
select is(pg_temp.line('{"id": "11ae0000-0000-7000-8000-000000000003", "replaces_line_id": "11ae0000-0000-7000-8000-000000000002", "superseded_by": null}'), 'OK', 'a line can be marked before the line that supersedes it is written');
select lives_ok($$set constraints public.pos_order_line_superseded_by_fkey immediate$$, 'the lines of a push are written in any order: the key is checked at the end');
select throws_ok($$update public.pos_order_line set superseded_by = gen_random_uuid() where id = '11ae0000-0000-7000-8000-000000000001'$$, '23503', null, 'at the end, a line is superseded by a line that exists');
select is(pg_temp.line('{"id": "11ae0000-0000-7000-8000-0000000000ff", "order_id": "0de70000-0000-7000-8000-000000000002", "check_id": "c4ec0000-0000-7000-8000-000000000009", "superseded_by": null}'), 'OK', 'a line of another order');
select throws_ok($$update public.pos_order_line set superseded_by = '11ae0000-0000-7000-8000-0000000000ff' where id = '11ae0000-0000-7000-8000-000000000001'$$, '23503', null, 'and by a line of the same order');
set constraints public.pos_order_line_superseded_by_fkey deferred;
-- the proof travels with the authorization it proves
select lives_ok($$update public.pos_order_line set void_authorized_by = gen_random_uuid(), void_authorization_proof = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' where id = '11ae0000-0000-7000-8000-000000000001'$$, 'a void carries the proof that its authorizer typed their PIN');
select throws_ok($$update public.pos_order_line set void_authorization_proof = 'not-a-proof' where id = '11ae0000-0000-7000-8000-000000000001'$$, '23514', null, 'a proof is 32 bytes in base64');
select throws_ok($$update public.pos_order_line set void_authorization_proof = repeat('A', 44) where id = '11ae0000-0000-7000-8000-000000000001'$$, '23514', null, 'with its padding');
select throws_ok($$update public.pos_order_line set void_at = '2026-12-01T19:30:00Z', void_authorization_proof = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA=' where id = '11ae0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_order_line.void_at is kept: only an earlier one replaces it, and it is never cleared', 'the proof is part of the void: a later void does not bring its own');
select is(pg_temp.line('{"void_at": null, "void_by": null, "void_authorized_by": null, "void_reason_code": null, "void_note": null, "void_was_prepared": null, "void_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}'),
          'ERR 23514', 'a proof with no void is refused');
select lives_ok($$update public.pos_payment set reversal_authorized_by = gen_random_uuid(), reversal_authorization_proof = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' where id = '9a1d0000-0000-7000-8000-000000000001'$$, 'a reversal carries its proof');
select throws_ok($$update public.pos_payment set reversal_authorization_proof = 'not-a-proof' where id = '9a1d0000-0000-7000-8000-000000000001'$$, '23514', null, 'in the same form');
select throws_ok($$update public.pos_payment set reversal_at = '2026-12-01T20:40:00Z', reversal_authorization_proof = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA=' where id = '9a1d0000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_payment.reversal_at is kept: only an earlier one replaces it, and it is never cleared', 'the proof is part of the reversal');
select is(pg_temp.pay('{"reversal_at": null, "reversal_by": null, "reversal_authorized_by": null, "reversal_reason_code": null, "reversal_note": null, "reversal_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}'),
          'ERR 23514', 'a proof with no reversal is refused');
select lives_ok($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, authorized_by, authorization_proof, device_id)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 'cancelled', now(), gen_random_uuid(), gen_random_uuid(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', gen_random_uuid())$$, 'an event carries the proof of who allowed it');
select throws_ok($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, authorization_proof, device_id)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 'reopened', now(), gen_random_uuid(), 'AAAA', gen_random_uuid())$$, '23514', null, 'in the same form');
select lives_ok($$insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, authorized_by, authorization_proof, device_id)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '5a1f7000-0000-7000-8000-000000000001', 'withdrawal', 100000, 'bank', now(), gen_random_uuid(), gen_random_uuid(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', gen_random_uuid())$$, 'a cash movement carries the proof of who allowed it');
select throws_ok($$insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, authorization_proof, device_id)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '5a1f7000-0000-7000-8000-000000000001', 'withdrawal', 100000, 'bank', now(), gen_random_uuid(), ' ', gen_random_uuid())$$, '23514', null, 'and never a blank one');
-- #655: one spelling per proof, as the contract's `Proof` (v0.30.1): the 43rd letter's 2 spare bits are zero
select is(pg_temp.line('{"void_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAw="}'), 'OK', 'a proof as an encoder spells it');
select is(encode(decode('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/=', 'base64'), 'base64'), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8=' /* '/' is 63; 60 is '8' */,
          'decode and encode give another spelling''s encoder spelling (the migration that tightened the checks relies on it)');
select is(pg_temp.line('{"void_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB="}'), 'ERR 23514', 'the same 32 bytes spelled another way are refused on a void');
select is(pg_temp.pay('{"reversal_authorization_proof": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB="}'), 'ERR 23514', 'on a reversal');
select throws_ok($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, authorized_by, authorization_proof, device_id)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '0de70000-0000-7000-8000-000000000001', 'cancelled', now(), gen_random_uuid(), gen_random_uuid(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/=', gen_random_uuid())$$, '23514', null, 'on an event');
select throws_ok($$insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, authorized_by, authorization_proof, device_id)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '5a1f7000-0000-7000-8000-000000000001', 'withdrawal', 100000, 'bank', now(), gen_random_uuid(), gen_random_uuid(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAx=', gen_random_uuid())$$, '23514', null, 'on a cash movement');

-- PIN sessions: documents a device pushes, kept as they came
select lives_ok($$insert into public.pos_pin_session (id, tenant_id, location_id, staff_id, device_id, started_at, proof)
  values ('51e55000-0000-7000-8000-000000000001', 'aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', '2026-12-01T18:00:00Z', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')$$, 'a PIN session is stored with the id the device gave it');
select is((select flags from public.pos_pin_session where id = '51e55000-0000-7000-8000-000000000001'), '{}'::text[], 'a session whose proof checks has no flag');
select lives_ok($$insert into public.pos_pin_session (tenant_id, location_id, staff_id, device_id, started_at, proof, flags)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', gen_random_uuid(), 'de71ce00-0000-7000-8000-0000000000a1', '2026-12-01T18:05:00Z', 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA=', array['identity_unverified'])$$,
  'a session whose proof fails, or of a person the server does not know, is stored too, flagged');
select throws_ok($$insert into public.pos_pin_session (tenant_id, location_id, staff_id, device_id, started_at, proof, flags)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', now(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', array['made_up'])$$,
  '23514', 'new row for relation "pos_pin_session" violates check constraint "pos_pin_session_flags_known"', 'it takes only the contract''s flags');
select throws_ok($$insert into public.pos_pin_session (tenant_id, location_id, staff_id, device_id, started_at, proof)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', now(), 'AAAA')$$, '23514', null, 'its proof has the form of a proof');
select throws_ok($$insert into public.pos_pin_session (tenant_id, location_id, staff_id, device_id, started_at, proof)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', now(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA9=')$$, '23514', null, 'in its one spelling (#655)');
select throws_ok($$insert into public.pos_pin_session (tenant_id, location_id, staff_id, device_id, started_at, proof)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', gen_random_uuid(), now(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')$$, '23503', null, 'it is of a device that was paired');
select throws_ok($$insert into public.pos_pin_session (tenant_id, location_id, staff_id, device_id, started_at, proof)
  values ('bbbbbbbb-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-0000000000b1', 'de71ce00-0000-7000-8000-0000000000a1', now(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')$$, '23503', null, 'of the same tenant');
select throws_ok($$insert into public.pos_pin_session (tenant_id, location_id, staff_id, device_id, started_at, proof)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'b1b1b1b1-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', now(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')$$, '23503', null, 'at a location of the tenant');
select is((select string_agg(left(proof, 1), ',' order by started_at) from public.pos_pin_session
           where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001' and device_id = 'de71ce00-0000-7000-8000-0000000000a1' and staff_id = '57aff000-0000-7000-8000-000000000001'
             and started_at <= '2026-12-01T20:00:00Z' and '2026-12-01T20:00:00Z' <= started_at + interval '12 hours' and flags = '{}'), 'A',
          'the proven sessions of a person on a device that cover an instant are found');
select is((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'pos_pin_session' and column_name in ('change_seq', 'updated_at', 'version')), 0::bigint,
          'a PIN session never changes and no device pulls one: no version, no sync number');
select is(pg_temp.attempt('service_role', $$insert into public.pos_pin_session (tenant_id, location_id, staff_id, device_id, started_at, proof) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '57aff000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', now(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')$$), 'OK', 'the backend stores a PIN session');
select is(pg_temp.attempt('service_role', 'update public.pos_pin_session set flags = flags'), 'ERR 42501 permission denied for table pos_pin_session', 'the backend cannot change one (privilege)');
select is(pg_temp.attempt('service_role', 'delete from public.pos_pin_session'), 'ERR 42501 permission denied for table pos_pin_session', 'nor delete one');
select is(pg_temp.attempt('postgres', 'update public.pos_pin_session set flags = flags'), 'ERR 42501 pos_pin_session is append-only', 'the owner role cannot change one (trigger)');
select is(pg_temp.attempt('postgres', 'delete from public.pos_pin_session'), 'ERR 42501 pos_pin_session is append-only', 'nor delete one');
select is(pg_temp.attempt('postgres', 'truncate public.pos_pin_session, public.pos_session_token'), 'ERR 42501 pos_pin_session is append-only', 'nor truncate them');

-- the token of a PIN session: minutes long, kept only as its hash
select lives_ok($$insert into public.pos_session_token (id, tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  values ('70ce0000-0000-7000-8000-000000000001', 'aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '51e55000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', '57aff000-0000-7000-8000-000000000001', pg_temp.h('session-token-1'), now() + interval '10 minutes')$$, 'a verified PIN session gets a token');
select lives_ok($$insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '51e55000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', '57aff000-0000-7000-8000-000000000001', pg_temp.h('session-token-2'), now() + interval '10 minutes')$$, 'and another when the first runs out, for the same session');
select throws_ok($$insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '51e55000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', '57aff000-0000-7000-8000-000000000001', pg_temp.h('session-token-1'), now() + interval '10 minutes')$$, '23505', null, 'a token hash is used once');
select throws_ok($$insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '51e55000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', '57aff000-0000-7000-8000-000000000001', 'the-token-itself', now() + interval '10 minutes')$$, '23514', null, 'a token is stored as its SHA-256, never as itself');
select throws_ok($$insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '51e55000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', '57aff000-0000-7000-8000-000000000001', pg_temp.h('session-token-3'), now())$$,
  '23514', 'new row for relation "pos_session_token" violates check constraint "pos_session_token_expires_later"', 'a token ends after it begins');
select throws_ok($$insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', gen_random_uuid(), 'de71ce00-0000-7000-8000-0000000000a1', '57aff000-0000-7000-8000-000000000001', pg_temp.h('session-token-3'), now() + interval '10 minutes')$$, '23503', null, 'it belongs to a PIN session the server has');
select throws_ok($$insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', '51e55000-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', '57aff000-0000-7000-8000-0000000000b1', pg_temp.h('session-token-3'), now() + interval '10 minutes')$$, '23503', null, 'and to a person of the tenant');
select is((select count(*) from public.pos_session_token k join public.pos_device d on d.tenant_id = k.tenant_id and d.id = k.device_id
           where k.token_hash = pg_temp.h('session-token-1') and k.expires_at > now() and d.revoked_at is null), 1::bigint, 'a call finds its token while the device is paired');
update public.pos_device set revoked_at = now() where id = 'de71ce00-0000-7000-8000-0000000000a1';
select is((select count(*) from public.pos_session_token k join public.pos_device d on d.tenant_id = k.tenant_id and d.id = k.device_id
           where k.token_hash = pg_temp.h('session-token-1') and k.expires_at > now() and d.revoked_at is null), 0::bigint, 'un-pairing the device ends its tokens, with no row to change');
select lives_ok($$delete from public.pos_session_token where expires_at < now() + interval '1 hour'$$, 'the backend deletes tokens that ran out');

-- push keys: what a key stood for and the answer it got
select lives_ok($$insert into public.pos_push_key (id, tenant_id, location_id, device_id, key_hash, fingerprint, response)
  values ('9054e000-0000-7000-8000-000000000001', 'aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', pg_temp.h('key-1'), pg_temp.h('documents-1'), '{"results": [], "server_time": "2026-12-01T20:00:00Z"}')$$,
  'a push key is stored with the fingerprint of its documents and the answer');
select is((select expires_at - created_at from public.pos_push_key where id = '9054e000-0000-7000-8000-000000000001'), interval '72 hours', 'it is kept 72 hours');
select is((select count(*) from public.pos_push_key where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001' and device_id = 'de71ce00-0000-7000-8000-0000000000a1' and key_hash = pg_temp.h('key-1') and fingerprint = pg_temp.h('documents-1')), 1::bigint,
          'the same key with the same documents finds its answer');
select is((select count(*) from public.pos_push_key where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001' and device_id = 'de71ce00-0000-7000-8000-0000000000a1' and key_hash = pg_temp.h('key-1') and fingerprint <> pg_temp.h('documents-2')), 1::bigint,
          'the same key with other documents is found too, to answer 409');
select throws_ok($$insert into public.pos_push_key (tenant_id, location_id, device_id, key_hash, fingerprint, response)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', pg_temp.h('key-1'), pg_temp.h('documents-2'), '{}')$$, '23505', null, 'a device uses a key once');
select lives_ok($$insert into public.pos_push_key (tenant_id, location_id, device_id, key_hash, fingerprint, response)
  select tenant_id, location_id, id, pg_temp.h('key-1'), pg_temp.h('documents-1'), '{}' from public.pos_device where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001' and location_id = 'a2a2a2a2-0000-7000-8000-000000000002'$$,
  'another device may use the same key');
select throws_ok($$insert into public.pos_push_key (tenant_id, location_id, device_id, key_hash, fingerprint, response)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', 'my-key', pg_temp.h('documents-2'), '{}')$$, '23514', null, 'a key is stored as its hash');
select throws_ok($$insert into public.pos_push_key (tenant_id, location_id, device_id, key_hash, fingerprint, response)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', 'de71ce00-0000-7000-8000-0000000000a1', pg_temp.h('key-2'), pg_temp.h('documents-2'), '[]')$$, '23514', null, 'the answer is a PushResponse');
select throws_ok($$insert into public.pos_push_key (tenant_id, location_id, device_id, key_hash, fingerprint, response)
  values ('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001', gen_random_uuid(), pg_temp.h('key-2'), pg_temp.h('documents-2'), '{}')$$, '23503', null, 'a key belongs to a paired device');
select throws_ok($$update public.pos_push_key set response = '{"results": [1]}' where id = '9054e000-0000-7000-8000-000000000001'$$,
  '42501', 'pos_push_key.response cannot change once written', 'the answer a key got never changes');
select throws_ok($$update public.pos_push_key set fingerprint = pg_temp.h('documents-2') where id = '9054e000-0000-7000-8000-000000000001'$$, '42501', null, 'nor what it stood for');
select lives_ok($$delete from public.pos_push_key where expires_at < now() + interval '73 hours'$$, 'the backend deletes keys that expired');

-- wrong pairing codes: five in ten minutes from one address, and a ceiling for all addresses together
create function pg_temp.addr(x text) returns text language sql as $$ select encode(sha256(x::bytea), 'hex') $$;
create function pg_temp.fail_at(x text, ago interval) returns void language sql as $$
  insert into public.device_pairing_failure (address, failed_at) values (pg_temp.addr(x), now() - ago) $$;
select is(app.pairing_wait(pg_temp.addr('a')), 0, 'an address with no wrong code may try');
select app.pairing_failed(pg_temp.addr('a')), app.pairing_failed(pg_temp.addr('a')), app.pairing_failed(pg_temp.addr('a')), app.pairing_failed(pg_temp.addr('a'));
select is(app.pairing_wait(pg_temp.addr('a')), 0, 'after four wrong codes it may still try');
select app.pairing_failed(pg_temp.addr('a'));
select is(app.pairing_wait(pg_temp.addr('a')), 600, 'after the fifth it waits until the oldest is ten minutes old');
select is(app.pairing_wait(pg_temp.addr('b')), 0, 'another address is not held back');
select is(app.pairing_wait(pg_temp.addr('a'), 6), 0, 'the limit is a setting');
select is(app.pairing_wait(pg_temp.addr('a'), 5, '20 minutes'), 1200, 'and so is the window');
delete from public.device_pairing_failure;
select pg_temp.fail_at('a', '9 minutes 30 seconds'), pg_temp.fail_at('a', '8 minutes'), pg_temp.fail_at('a', '7 minutes'), pg_temp.fail_at('a', '6 minutes'), pg_temp.fail_at('a', '10 seconds');
select is(app.pairing_wait(pg_temp.addr('a')), 30, 'the wait is what is left until the oldest of the five is ten minutes old');
update public.device_pairing_failure set failed_at = now() - interval '10 minutes 1 second' where failed_at < now() - interval '9 minutes';
select is(app.pairing_wait(pg_temp.addr('a')), 0, 'once it is, four are left in the window and the address may try');
select app.pairing_failed(pg_temp.addr('a'));
select is(app.pairing_wait(pg_temp.addr('a')), 120, 'a fifth again: now the oldest in the window is the one of eight minutes ago');
select app.pairing_succeeded(pg_temp.addr('a'));
select is((select count(*) from public.device_pairing_failure where address = pg_temp.addr('a') and forgiven_at is null), 0::bigint, 'a right code forgives the wrong ones of its address (#949: they stay as rows)');
select is(app.pairing_wait(pg_temp.addr('a')), 120, 'an address with no site above it has only its own five: a pairing gives it no fresh budget (53_pairing_budget has the two-key case)');
delete from public.device_pairing_failure;
insert into public.device_pairing_failure (address, failed_at)
  select pg_temp.addr('n' || n), now() - case when n = 1 then interval '9 minutes' else interval '4 minutes' end from generate_series(1, 200) n;
-- TM-272: the ceiling holds back only addresses that made a mistake (48_pairing_pin_hardening has the rest)
select is(app.pairing_wait(pg_temp.addr('fresh')), 0, 'two hundred wrong codes from two hundred addresses: an address that never failed still pairs');
select is(app.pairing_wait(pg_temp.addr('fresh'), 5, '10 minutes', 201), 0, 'the ceiling for all addresses is a setting too');
select pg_temp.fail_at('old', '2 days');
select app.pairing_failed(pg_temp.addr('z'));
select is((select count(*) from public.device_pairing_failure where failed_at < now() - interval '1 day'), 0::bigint, 'failures older than a day are dropped as new ones come');
select throws_ok($$insert into public.device_pairing_failure (address) values ('203.0.113.7')$$, '23514', null, 'an address is stored as a keyed hash, never as itself');
select ok(has_function_privilege('service_role', 'app.pairing_wait(text, int, interval, int, int)', 'execute')
          and has_function_privilege('service_role', 'app.pairing_failed(text)', 'execute')
          and has_function_privilege('service_role', 'app.pairing_succeeded(text)', 'execute'), 'the backend counts pairing tries');
select is(pg_temp.attempt('service_role', $$select app.pairing_wait(repeat('0', 64)), app.pairing_failed(repeat('0', 64)), app.pairing_succeeded(repeat('0', 64))$$), 'OK', 'with the privileges it has');

-- sync -------------------------------------------------------------------------------------------------
-- A fresh location, so the numbers below are exact.
insert into public.location (tenant_id, id, name, timezone) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', 'Roma', 'America/Mexico_City');
select is(app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'), 0::bigint, 'a location with no change stands at 0');
select is(app.lock_sync('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'), 0::bigint, 'locking a location''s sequence takes no number');
select is(app.next_sync_seq('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'), 1::bigint, 'a location''s sequence starts at 1');
select is(app.next_sync_seq('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'), 2::bigint, 'and goes up by one');
select is(app.lock_sync('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'), 2::bigint, 'the lock answers where the location stands');
select is(app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'), 2::bigint, 'and so does the head');
select is(pg_temp.attempt('service_role', $$select app.lock_sync('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'), app.next_sync_seq('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'), app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003')$$), 'OK', 'the backend locks, takes a number and reads the head');
select is((select last_seq from public.sync_counter where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'), 3::bigint, 'the counter remembers the last number');
select throws_ok($$select app.next_sync_seq('aaaaaaaa-0000-7000-8000-000000000001', 'b1b1b1b1-0000-7000-8000-000000000001')$$, '23503', null, 'no counter for a location of another tenant');
-- TM-257: a counter only goes up, and stays
select throws_ok($$update public.sync_counter set last_seq = 2 where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'$$, '42501', 'sync_counter.last_seq never goes back', 'a counter never goes back');
select lives_ok($$update public.sync_counter set last_seq = 10 where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'$$, 'skipping numbers is harmless');
select throws_ok($$update public.sync_counter set location_id = 'a2a2a2a2-0000-7000-8000-000000000002' where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'$$, '42501', 'sync_counter.location_id cannot change once written', 'a counter never moves to another location');
select throws_ok($$delete from public.sync_counter where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'$$, '42501', 'sync_counter rows are never deleted', 'a counter is never deleted: it would start again at 1');
select throws_ok($$truncate public.sync_counter$$, '42501', 'sync_counter rows are never deleted', 'nor all of them');
select is(pg_temp.attempt('service_role', $$delete from public.sync_counter where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'$$), 'ERR 42501 sync_counter rows are never deleted', 'not by the backend either');

-- TM-257: the database takes the number, in the statement that writes. How far the head of the
-- fresh location moved, and whether the row carries exactly that number:
create function pg_temp.moved(stmt text) returns bigint language plpgsql as $$
declare before constant bigint := app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003');
begin
  execute stmt;
  return app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003') - before;
end $$;
create function pg_temp.at_head(tbl text, row_id uuid) returns boolean language plpgsql as $$
declare n bigint;
begin
  execute format('select change_seq from public.%I where id = $1', tbl) into n using row_id;
  return n = app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003');
end $$;
-- TM-535: a part written in the transaction that already numbered its order does not renumber it
-- (the order commits whole at that number). This file is one transaction, so a part "written
-- later" first forgets which transaction took the location's numbers, as a commit would.
create function pg_temp.moved_later(stmt text) returns bigint language plpgsql as $$
begin
  update public.sync_counter set xact_id = null where location_id = 'a3a3a3a3-0000-7000-8000-000000000003';
  return pg_temp.moved(stmt);
end $$;
create temp table other_heads as select l.id, app.sync_head(l.tenant_id, l.id) as head from public.location l where l.id in ('a1a1a1a1-0000-7000-8000-000000000001', 'a2a2a2a2-0000-7000-8000-000000000002', 'b1b1b1b1-0000-7000-8000-000000000001');

select is(pg_temp.moved($$insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
  values ('0de70000-0000-7000-8000-000000000003', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '2026-12-01', 'C-0001', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), 1)$$), 1::bigint, 'a new order takes one number');
select is((select change_seq from public.pos_order where id = '0de70000-0000-7000-8000-000000000003'), 11::bigint, 'the next one of its location, not the one the writer sent');
select is(pg_temp.moved($$insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at)
  values ('0de70000-0000-7000-8000-000000000004', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '2026-12-01', 'C-0002', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now())$$), 1::bigint, 'the writer need not send a number at all');
select is(pg_temp.moved($$update public.pos_order set note = 'sin prisa', change_seq = 1 where id = '0de70000-0000-7000-8000-000000000003'$$), 1::bigint, 'a change of the order takes a new number');
select ok(pg_temp.at_head('pos_order', '0de70000-0000-7000-8000-000000000003'), 'and a number written by hand cannot put it back');
select is(pg_temp.moved($$update public.pos_order set note = 'sin prisa' where id = '0de70000-0000-7000-8000-000000000003'$$), 1::bigint, 'every write of the order takes a number: what counts as a change is the merge''s business');
select throws_ok($$update public.pos_order set folio = 'C-0009' where id = '0de70000-0000-7000-8000-000000000003'$$, '42501', 'pos_order.folio cannot change once written', 'the header of the order is still fixed');
select is(pg_temp.moved_later($$insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values ('c4ec0000-0000-7000-8000-000000000007', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '0de70000-0000-7000-8000-000000000003', 1), ('c4ec0000-0000-7000-8000-000000000008', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '0de70000-0000-7000-8000-000000000003', 2), ('c4ec0000-0000-7000-8000-00000000000a', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '0de70000-0000-7000-8000-000000000004', 1)$$), 2::bigint,
  'new checks give each of their orders one new number, however many checks the statement wrote');
select ok(pg_temp.at_head('pos_order', '0de70000-0000-7000-8000-000000000003') or pg_temp.at_head('pos_order', '0de70000-0000-7000-8000-000000000004'), 'the orders carry those numbers');
select is(pg_temp.moved_later($$update public.pos_check set total = 100 where id = 'c4ec0000-0000-7000-8000-000000000007'$$), 1::bigint, 'a changed check gives its order a new number');
select is(pg_temp.moved_later($$insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price, tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax)
  values ('11ae0000-0000-7000-8000-000000000007', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '0de70000-0000-7000-8000-000000000003', 'c4ec0000-0000-7000-8000-000000000007', gen_random_uuid(), 'Taco', 1, 2800, 0.16, now(), gen_random_uuid(), gen_random_uuid(), 2800, 0, 2800, 386)$$), 1::bigint, 'a new line gives its order a new number');
select ok(pg_temp.at_head('pos_order', '0de70000-0000-7000-8000-000000000003'), 'the order carries it');
select is(pg_temp.moved_later($$update public.pos_order_line set sent_at = now() where id = '11ae0000-0000-7000-8000-000000000007'$$), 1::bigint, 'so does a line sent to its station');
select is(pg_temp.moved_later($$insert into public.pos_payment (id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, created_at_device, created_by, device_id)
  values ('9a1d0000-0000-7000-8000-000000000007', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '0de70000-0000-7000-8000-000000000003', 'c4ec0000-0000-7000-8000-000000000007', '5a1f7000-0000-7000-8000-000000000007', 'card', 2800, now(), gen_random_uuid(), gen_random_uuid())$$), 1::bigint, 'a payment');
select is(pg_temp.moved_later($$update public.pos_payment set reversal_at = now(), reversal_by = gen_random_uuid(), reversal_reason_code = 'wrong_method' where id = '9a1d0000-0000-7000-8000-000000000007'$$), 1::bigint, 'a reversal');
select is(pg_temp.moved_later($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '0de70000-0000-7000-8000-000000000003', 'reprinted', now(), gen_random_uuid(), gen_random_uuid())$$), 1::bigint, 'an event');
select is(pg_temp.moved_later($$delete from public.pos_check where id = 'c4ec0000-0000-7000-8000-000000000008'$$), 1::bigint, 'and a check that leaves the order');
select ok(pg_temp.at_head('pos_order', '0de70000-0000-7000-8000-000000000003'), 'after all of it the order stands at the head of its location');
select is(pg_temp.moved($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '0de70000-0000-7000-8000-000000000003', 'reprinted', now(), gen_random_uuid(), gen_random_uuid())$$), 0::bigint,
  'a part written in the transaction that numbered its order takes no number: the order commits whole at it (TM-535)');
select is(pg_temp.moved($$update public.pos_order set note = 'otra vez' where id = '0de70000-0000-7000-8000-000000000003'$$), 1::bigint, 'the order''s own write still takes one');
select is((select xact_first_seq from public.sync_counter where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'),
          (select change_seq from public.pos_order where id = '0de70000-0000-7000-8000-000000000003') - 1,
          'the counter keeps the first number this transaction took there since it last forgot');
-- a transaction id can come back after a logical restore into a new cluster: the start time tells
update public.sync_counter set xact_started = xact_started - interval '1 day' where location_id = 'a3a3a3a3-0000-7000-8000-000000000003';
select is(pg_temp.moved($$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '0de70000-0000-7000-8000-000000000003', 'reprinted', now(), gen_random_uuid(), gen_random_uuid())$$), 1::bigint,
  'a note with this transaction''s id but an earlier start is another transaction''s: the part renumbers its order');
select is((select xact_first_seq from public.sync_counter where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'),
          (select change_seq from public.pos_order where id = '0de70000-0000-7000-8000-000000000003'),
          'and the counter starts this transaction''s numbers there again, not from the other one''s first');
select is(pg_temp.moved($$update public.pos_order_line set sent_at = sent_at where false$$), 0::bigint, 'a statement that touches no row takes no number');
select is(pg_temp.moved($$insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq)
  values ('5a1f7000-0000-7000-8000-000000000007', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', gen_random_uuid(), '2026-12-01', now(), gen_random_uuid(), 50000, now(), 1)$$), 1::bigint, 'a new shift takes one number');
select ok(pg_temp.at_head('pos_shift', '5a1f7000-0000-7000-8000-000000000007'), 'the next one, not the one the writer sent');
select is(pg_temp.moved($$update public.pos_shift set expected_cash = 52800, change_seq = 1 where id = '5a1f7000-0000-7000-8000-000000000007'$$), 1::bigint, 'a change of the shift takes a new number');
select ok(pg_temp.at_head('pos_shift', '5a1f7000-0000-7000-8000-000000000007'), 'and carries it');
select is(pg_temp.moved($$insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, device_id, change_seq)
  values ('ca540000-0000-7000-8000-000000000007', 'aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', '5a1f7000-0000-7000-8000-000000000007', 'cash_in', 100, 'ok', now(), gen_random_uuid(), gen_random_uuid(), 1)$$), 1::bigint, 'a cash movement takes one number');
select ok(pg_temp.at_head('pos_cash_movement', 'ca540000-0000-7000-8000-000000000007'), 'the next one, not the one the writer sent');
select is((select count(*) from other_heads o join public.location l on l.id = o.id where app.sync_head(l.tenant_id, l.id) <> o.head), 0::bigint,
  'none of it moved the sequence of another location');
select is((select count(*) from (select change_seq from public.pos_order where location_id = 'a3a3a3a3-0000-7000-8000-000000000003' union all select change_seq from public.pos_shift where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'
                                 union all select change_seq from public.pos_cash_movement where location_id = 'a3a3a3a3-0000-7000-8000-000000000003') x
           where change_seq > app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003')), 0::bigint, 'no document carries a number above the head');

-- the change feed of the catalog
select is(pg_temp.moved($$select app.record_sync_change('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', 'table', '7ab1e000-0000-7000-8000-000000000001')$$), 1::bigint, 'a recorded change takes the next number of its location');
select is((select entity_type || ':' || deleted::text || ':' || (seq = app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003'))::text from public.sync_change where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'), 'table:false:true', 'and carries it');
select is(pg_temp.moved($$insert into public.sync_change (tenant_id, location_id, seq, entity_type, entity_id) values ('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', 1, 'table', gen_random_uuid())$$), 1::bigint, 'a row written by hand takes the next number too');
select is((select max(seq) = app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003') and min(seq) > 10 from public.sync_change where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'), true, 'whatever number it came with');
select throws_ok($$update public.sync_change set seq = 1 where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'$$, '42501', 'sync_change.seq cannot change once written', 'the number of a recorded change is fixed');
select throws_ok($$update public.sync_change set deleted = true where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'$$, '42501', 'sync_change.deleted cannot change once written', 'and so is the rest of the row');
select app.record_sync_change('aaaaaaaa-0000-7000-8000-000000000001', null, 'menu_item', '1e000000-0000-7000-8000-000000000001', true);
select is((select string_agg(left(c.location_id::text, 2) || ':' || c.deleted::text || ':' || (c.seq = app.sync_head(c.tenant_id, c.location_id))::text, ' ' order by c.location_id)
           from public.sync_change c where c.entity_type = 'menu_item' and c.tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001'),
          'a1:true:true a2:true:true a3:true:true', 'a tenant-level change is recorded once per location of the tenant, each with its own next number');
select is((select count(*) from public.sync_change where tenant_id = 'bbbbbbbb-0000-7000-8000-000000000002'), 0::bigint, 'and in no other tenant');
select throws_ok($$select app.record_sync_change('aaaaaaaa-0000-7000-8000-000000000001', 'b1b1b1b1-0000-7000-8000-000000000001', 'table', gen_random_uuid())$$,
  'P0002', null, 'a change for a location that is not the tenant''s is refused');
select lives_ok($$delete from public.sync_change where location_id = 'a3a3a3a3-0000-7000-8000-000000000003'$$, 'the backend may drop old changes');
select is(pg_temp.moved($$select app.record_sync_change('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003', 'table', gen_random_uuid())$$), 1::bigint, 'and the numbers go on from where they were');

-- TM-257: a change of the location, or of the settings, is recorded for the devices by the database
create function pg_temp.recorded(kind text) returns text language sql as $$
  select coalesce(string_agg(left(c.location_id::text, 2) || ':' || (c.entity_id = case kind when 'location' then c.location_id else c.tenant_id end)::text
                             || ':' || c.deleted::text, ' ' order by c.location_id, c.seq), '<none>')
  from public.sync_change c where c.tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001' and c.entity_type = kind
$$;
select is(pg_temp.recorded('location'), '<none>', 'no change of a location is recorded yet (creating one is not a change)');
select is(pg_temp.moved($$update public.location set name = 'Roma Norte' where id = 'a3a3a3a3-0000-7000-8000-000000000003'$$), 1::bigint, 'a new name takes the next number of that location');
select is(pg_temp.recorded('location'), 'a3:true:false', 'and is recorded for that location alone, as a change of the location itself');
select is((select seq = app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a3a3a3a3-0000-7000-8000-000000000003') from public.sync_change where entity_type = 'location' and location_id = 'a3a3a3a3-0000-7000-8000-000000000003'), true, 'with that number');
select is(pg_temp.moved($$update public.location set receipt = '{"trade_name":"La Roma","tax_regime":"612 Personas Físicas con Actividades Empresariales y Profesionales"}' where id = 'a3a3a3a3-0000-7000-8000-000000000003'$$), 1::bigint, 'a new receipt header is recorded');
select is(pg_temp.moved($$update public.location set timezone = 'America/Monterrey' where id = 'a3a3a3a3-0000-7000-8000-000000000003'$$), 1::bigint, 'a new time zone');
select is(pg_temp.moved($$update public.location set business_day_cutoff = '04:00' where id = 'a3a3a3a3-0000-7000-8000-000000000003'$$), 1::bigint, 'a new day cutoff');
select is(pg_temp.moved($$update public.location set address = 'Calle 1', closed_weekdays = '{1}' where id = 'a3a3a3a3-0000-7000-8000-000000000003'$$), 1::bigint, 'the address and the closed days, in one write, once');
select is(pg_temp.moved($$update public.location set name = name, receipt = receipt, sr_version = '10' where id = 'a3a3a3a3-0000-7000-8000-000000000003'$$), 0::bigint, 'writing the same values, or a column no device has, records nothing');
select is(pg_temp.recorded('location'), 'a3:true:false a3:true:false a3:true:false a3:true:false a3:true:false', 'five changes, all of that location');
select is(pg_temp.attempt('service_role', $$update public.location set name = 'Roma Sur' where id = 'a3a3a3a3-0000-7000-8000-000000000003'$$), 'OK', 'the backend''s own write of a location works, and is recorded');
select is((select count(*) from public.sync_change where entity_type = 'location' and location_id = 'a3a3a3a3-0000-7000-8000-000000000003'), 6::bigint, 'six now');

select is(pg_temp.recorded('settings'), '<none>', 'no change of the settings is recorded yet');
select is(pg_temp.moved($$update public.tenant set settings = '{"default_tax_rate":"0.16","tip_presets_pct":["10","15","20"]}' where id = 'aaaaaaaa-0000-7000-8000-000000000001'$$), 1::bigint, 'new settings take the next number of every location of the tenant');
select is(pg_temp.recorded('settings'), 'a1:true:false a2:true:false a3:true:false', 'one row per location, as a change of the tenant''s settings');
select is((select count(*) from public.sync_change where tenant_id = :TB), 0::bigint, 'tenant B heard of none of the settings writes either');
-- a settings change another tenant left behind (as a db test run before this file can) must not count (#479)
-- (an older settings row of a location whose head has moved on since)
insert into public.sync_change (tenant_id, location_id, seq, entity_type, entity_id) values (:TB, :B1, 1, 'settings', :TB);
select app.record_sync_change(:TB, :B1, 'table', gen_random_uuid());
select is((select bool_and(c.seq = app.sync_head(c.tenant_id, c.location_id)) from public.sync_change c where c.tenant_id = :TA and c.entity_type = 'settings'), true, 'each with the head of its own location');
delete from public.sync_change where tenant_id = :TB;
select is(pg_temp.moved($$update public.tenant set name = 'Tenant A, S.A.', settings = settings where id = 'aaaaaaaa-0000-7000-8000-000000000001'$$), 0::bigint, 'a change of the tenant that is not of its settings records nothing');
select is(pg_temp.attempt('service_role', $$update public.tenant set settings = settings || '{"card_fee_pct":"3.5"}' where id = 'aaaaaaaa-0000-7000-8000-000000000001'$$), 'OK', 'the backend''s own write of the settings works, and is recorded');
select is((select count(*) from public.sync_change where entity_type = 'settings' and tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001'), 6::bigint, 'three more rows');
select is((select count(*) from public.sync_change where tenant_id = 'bbbbbbbb-0000-7000-8000-000000000002'), 0::bigint, 'tenant B heard of none of it');

select * from finish();
rollback;
