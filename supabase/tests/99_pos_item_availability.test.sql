-- #1244: a manager marks a dish sold out from a POS device (migration 20261220100000).
-- app.pos_set_item_availability: the clock decides (latest wins, in any order), the person needs
-- pos.void at the device's location, the dish must be sold there, every applied change of the value
-- writes one audit row and puts the dish in the devices' next pull, and a back-office change of the
-- flag is stamped at the server's clock.
begin;
select plan(24);
set constraints all immediate;

\set T '''f1244000-0000-7000-8000-000000000000'''
\set L1 '''f1244000-0000-7000-8000-0000000000a1'''
\set L2 '''f1244000-0000-7000-8000-0000000000a2'''
\set D1 '''f1244000-0000-7000-8000-0000000000d1'''
\set U '''f1244000-0000-7000-8000-00000000000e'''
\set CAT '''f1244000-0000-7000-8000-0000000000c1'''
\set AGUACATE '''f1244000-0000-7000-8000-0000000000b1'''
\set OTRO '''f1244000-0000-7000-8000-0000000000b2'''
\set ELOTRO '''f1244000-0000-7000-8000-0000000000b3'''
\set GERENTE '''f1244000-0000-7000-8000-0000000000f1'''
\set MESERO '''f1244000-0000-7000-8000-0000000000f2'''
\set AJENO '''f1244000-0000-7000-8000-0000000000f3'''

insert into public.tenant (id, name) values (:T, 'Agotados');
insert into public.location (tenant_id, id, name, timezone) values
  (:T, :L1, 'Centro', 'America/Mexico_City'), (:T, :L2, 'Norte', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U, 'Dueño');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :T, :L1, 'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('t1244'::bytea), 'hex'), :U);
insert into public.menu_category (tenant_id, id, name) values (:T, :CAT, 'Platos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind) values
  (:T, :AGUACATE, null, 'Guacamole', :CAT, 'dish'),
  (:T, :OTRO, :L1, 'Sopa', :CAT, 'dish'),
  (:T, :ELOTRO, :L2, 'Pozole del Norte', :CAT, 'dish');
insert into public.staff (id, tenant_id, display_name, pos_role) values
  (:GERENTE, :T, 'Marisol', 'manager'), (:MESERO, :T, 'Ana', 'waiter'), (:AJENO, :T, 'Beto', 'manager');
insert into public.staff_location (tenant_id, staff_id, location_id) values
  (:T, :GERENTE, :L1), (:T, :MESERO, :L1), (:T, :AJENO, :L2);

create temp table seen as select max(seq) as after from public.sync_change where tenant_id = :T;

-- the clock decides ------------------------------------------------------------------------------
select results_eq(
  $$select is_available, changed_at, applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b1', false,
      now() - interval '10 minutes', 'f1244000-0000-7000-8000-0000000000f1')$$,
  $$select false, now() - interval '10 minutes', true$$,
  'a manager marks a dish sold out: applied, with the clock of the PIN'
) ;
select is((select is_available from public.menu_item_location where menu_item_id = :AGUACATE and location_id = :L1),
  false, 'the dish is sold out at the location');
select is((select count(*)::int from public.audit_log where entity_id = :AGUACATE and action = 'menu_item.availability_set'),
  1, 'one audit row');
select is((select after ->> 'authorized_by' from public.audit_log where entity_id = :AGUACATE and action = 'menu_item.availability_set'),
  'f1244000-0000-7000-8000-0000000000f1', 'the audit row names the manager');
select ok((select count(*) from public.sync_change c where c.tenant_id = :T and c.entity_id = :AGUACATE
           and c.seq > (select after from seen)) > 0, 'the dish is in the devices'' next pull');

-- an older change that arrives later loses, and writes nothing
select results_eq(
  $$select is_available, applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b1', true,
      now() - interval '20 minutes', 'f1244000-0000-7000-8000-0000000000f1')$$,
  $$values (false, false)$$, 'an older un-86 arrives last: it loses and says what stands');
select is((select count(*)::int from public.audit_log where entity_id = :AGUACATE and action = 'menu_item.availability_set'),
  1, 'a change that lost writes no audit row');
-- a later change wins
select is((select applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b1', true,
      now() - interval '5 minutes', 'f1244000-0000-7000-8000-0000000000f1')), true, 'a later un-86 wins');
select is((select is_available from public.menu_item_location where menu_item_id = :AGUACATE and location_id = :L1),
  true, 'the dish is back');
-- the same change twice changes nothing more
select is((select applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b1', true,
      now() - interval '5 minutes', 'f1244000-0000-7000-8000-0000000000f1')), true, 'sent twice: the same answer');
select is((select count(*)::int from public.audit_log where entity_id = :AGUACATE and action = 'menu_item.availability_set'),
  2, 'and no second audit row');
-- a stale "agotado" cannot override a later "hay" that was recorded on a dish with no row before
select is((select applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b2', true,
      now(), 'f1244000-0000-7000-8000-0000000000f1')), true, 'an un-86 of a dish never marked records its clock');
select is((select applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b2', false,
      now() - interval '1 hour', 'f1244000-0000-7000-8000-0000000000f1')), false, 'so an older mark is kept out');

-- a clock far ahead is refused -------------------------------------------------------
select throws_ok(
  $$select * from app.pos_set_item_availability('f1244000-0000-7000-8000-0000000000d1',
      'f1244000-0000-7000-8000-0000000000b1', false, now() + interval '3 days',
      'f1244000-0000-7000-8000-0000000000f1')$$,
  '22023', null, 'a clock days ahead is refused, not moved, so its proof cannot be replayed later');

-- who may, and what ------------------------------------------------------------------------------
select throws_ok(
  $$select * from app.pos_set_item_availability('f1244000-0000-7000-8000-0000000000d1',
      'f1244000-0000-7000-8000-0000000000b2', false, now(), 'f1244000-0000-7000-8000-0000000000f2')$$,
  '42501', null, 'a waiter holds no pos.sold_out (pos.void before #1664)');
select throws_ok(
  $$select * from app.pos_set_item_availability('f1244000-0000-7000-8000-0000000000d1',
      'f1244000-0000-7000-8000-0000000000b2', false, now(), 'f1244000-0000-7000-8000-0000000000f3')$$,
  '42501', null, 'a manager of another location may not');
select throws_ok(
  $$select * from app.pos_set_item_availability('f1244000-0000-7000-8000-0000000000d1',
      'f1244000-0000-7000-8000-0000000000b3', false, now(), 'f1244000-0000-7000-8000-0000000000f1')$$,
  'P0002', null, 'a dish of another location is not found');

-- a back-office change of the flag is stamped at the server's clock ------------------------------
-- (two fresh dishes with no clock yet, so only the trigger can have stamped them)
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind) values
  (:T, 'f1244000-0000-7000-8000-0000000000b4', :L1, 'Caldo', :CAT, 'dish'),
  (:T, 'f1244000-0000-7000-8000-0000000000b5', :L1, 'Flan', :CAT, 'dish');
insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available) values
  (:T, :L1, 'f1244000-0000-7000-8000-0000000000b4', true);
select is((select availability_changed_at from public.menu_item_location
           where menu_item_id = 'f1244000-0000-7000-8000-0000000000b4'), null,
  'a row inserted available has no clock');
update public.menu_item_location set is_available = false
where menu_item_id = 'f1244000-0000-7000-8000-0000000000b4' and location_id = :L1;
select ok((select availability_changed_at from public.menu_item_location
           where menu_item_id = 'f1244000-0000-7000-8000-0000000000b4') >= now() - interval '1 minute',
  'the back office''s change counts at the server''s clock');
select is((select applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b4', true,
      now() - interval '1 minute', 'f1244000-0000-7000-8000-0000000000f1')), false,
  'so a stale offline mark made before that edit loses to it');
insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available) values
  (:T, :L1, 'f1244000-0000-7000-8000-0000000000b5', false);
select ok((select availability_changed_at from public.menu_item_location
           where menu_item_id = 'f1244000-0000-7000-8000-0000000000b5') is not null,
  'a row inserted sold out is stamped too');
-- at an equal clock, sold out wins whatever arrived first
select is((select applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b5', true,
      (select availability_changed_at from public.menu_item_location
        where menu_item_id = 'f1244000-0000-7000-8000-0000000000b5'),
      'f1244000-0000-7000-8000-0000000000f1')), false,
  'a "hay" at the very clock of an "agotado" loses');
-- a back-office undo of a mark whose clock is ahead of the server's is stamped after it
select is((select applied from app.pos_set_item_availability(
      'f1244000-0000-7000-8000-0000000000d1', 'f1244000-0000-7000-8000-0000000000b5', false,
      now() + interval '4 minutes', 'f1244000-0000-7000-8000-0000000000f1')), true,
  'a device mark with a clock 4 minutes ahead is applied');
update public.menu_item_location set is_available = true
where menu_item_id = 'f1244000-0000-7000-8000-0000000000b5' and location_id = :L1;
select ok((select availability_changed_at from public.menu_item_location
           where menu_item_id = 'f1244000-0000-7000-8000-0000000000b5') > now() + interval '4 minutes',
  'the back office''s undo is stamped after the device clock it undoes');

select * from finish();
rollback;
