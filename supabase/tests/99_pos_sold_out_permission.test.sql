-- #1664 (migration 20261226210000, proposed, "cocina-agota"): the cook marks a dish agotado and
-- back. app.pos_set_item_availability takes a person who holds pos.sold_out at the device's
-- location (kitchen, manager, admin, owner); a cashier, a waiter or a cook of another location
-- may not. The audit row names the cook, the device and the mark's clock.
begin;
select plan(9);
set constraints all immediate;

\set T '''f1664000-0000-7000-8000-000000000000'''
\set L1 '''f1664000-0000-7000-8000-0000000000a1'''
\set L2 '''f1664000-0000-7000-8000-0000000000a2'''
\set D1 '''f1664000-0000-7000-8000-0000000000d1'''
\set U '''f1664000-0000-7000-8000-00000000000e'''
\set CAT '''f1664000-0000-7000-8000-0000000000c1'''
\set GRINGA '''f1664000-0000-7000-8000-0000000000b1'''
\set COCINERA '''f1664000-0000-7000-8000-0000000000f1'''
\set CAJERO '''f1664000-0000-7000-8000-0000000000f2'''
\set AJENA '''f1664000-0000-7000-8000-0000000000f3'''

insert into public.tenant (id, name) values (:T, 'Cocina agota');
insert into public.location (tenant_id, id, name, timezone) values
  (:T, :L1, 'Centro', 'America/Mexico_City'), (:T, :L2, 'Norte', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U, 'Dueño');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :T, :L1, 'Cocina', 'android', '1.0.0', 'K', encode(sha256('t1664'::bytea), 'hex'), :U);
insert into public.menu_category (tenant_id, id, name) values (:T, :CAT, 'Tacos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind) values
  (:T, :GRINGA, null, 'Gringa de pastor', :CAT, 'dish');
insert into public.staff (id, tenant_id, display_name, pos_role) values
  (:COCINERA, :T, 'Lupe', 'kitchen'), (:CAJERO, :T, 'Beto', 'cashier'), (:AJENA, :T, 'Chuy', 'kitchen');
insert into public.staff_location (tenant_id, staff_id, location_id) values
  (:T, :COCINERA, :L1), (:T, :CAJERO, :L1), (:T, :AJENA, :L2);

select is('pos.sold_out' = any (app.role_permissions('kitchen')), true, 'the kitchen role holds pos.sold_out');
select is('pos.sold_out' = any (app.role_permissions('waiter')) or 'pos.sold_out' = any (app.role_permissions('cashier')),
  false, 'waiters and cashiers do not: a manager''s PIN for them (D4)');

select results_eq(
  $$select is_available, changed_at, applied from app.pos_set_item_availability(
      'f1664000-0000-7000-8000-0000000000d1', 'f1664000-0000-7000-8000-0000000000b1', false,
      now() - interval '3 minutes', 'f1664000-0000-7000-8000-0000000000f1')$$,
  $$select false, now() - interval '3 minutes', true$$,
  'the cook marks the dish agotado: applied, with the clock of her tap');
select is((select after ->> 'authorized_by' from public.audit_log where entity_id = :GRINGA and action = 'menu_item.availability_set'),
  'f1664000-0000-7000-8000-0000000000f1', 'the audit row names the cook');
select is((select after ->> 'device_id' from public.audit_log where entity_id = :GRINGA and action = 'menu_item.availability_set'),
  'f1664000-0000-7000-8000-0000000000d1', 'and the tablet');
select is((select (after ->> 'changed_at')::timestamptz from public.audit_log where entity_id = :GRINGA and action = 'menu_item.availability_set'),
  now() - interval '3 minutes', 'and when');
select is((select applied from app.pos_set_item_availability(
      'f1664000-0000-7000-8000-0000000000d1', 'f1664000-0000-7000-8000-0000000000b1', true,
      now() - interval '1 minute', 'f1664000-0000-7000-8000-0000000000f1')), true, 'and back ("Hay de nuevo")');

select throws_ok(
  $$select * from app.pos_set_item_availability('f1664000-0000-7000-8000-0000000000d1',
      'f1664000-0000-7000-8000-0000000000b1', false, now(), 'f1664000-0000-7000-8000-0000000000f2')$$,
  '42501', null, 'a cashier holds no pos.sold_out');
select throws_ok(
  $$select * from app.pos_set_item_availability('f1664000-0000-7000-8000-0000000000d1',
      'f1664000-0000-7000-8000-0000000000b1', false, now(), 'f1664000-0000-7000-8000-0000000000f3')$$,
  '42501', null, 'a cook of another location may not');

select * from finish();
rollback;
