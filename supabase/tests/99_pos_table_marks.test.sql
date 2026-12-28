-- #1923 (migration 20261229210000, proposed, "apartar-mesa"): a free table held for a reservation,
-- or out of service, from a POS device. app.pos_set_table_mark: the clock decides each fact apart
-- (latest wins, ties by the shared rule), a hold needs pos.sell and the service pos.void at the
-- device's location, the table must be an active one there, a clock ahead is refused, every applied
-- change writes one audit row without the name, and the table goes in the devices' next pull.
begin;
select plan(21);
set constraints all immediate;

\set T '''f1923000-0000-7000-8000-000000000000'''
\set L1 '''f1923000-0000-7000-8000-0000000000a1'''
\set L2 '''f1923000-0000-7000-8000-0000000000a2'''
\set D1 '''f1923000-0000-7000-8000-0000000000d1'''
\set U '''f1923000-0000-7000-8000-00000000000e'''
\set AREA '''f1923000-0000-7000-8000-0000000000c1'''
\set AREA2 '''f1923000-0000-7000-8000-0000000000c2'''
\set MESA7 '''f1923000-0000-7000-8000-0000000000b7'''
\set NORTE '''f1923000-0000-7000-8000-0000000000b8'''
\set GERENTE '''f1923000-0000-7000-8000-0000000000f1'''
\set MESERO '''f1923000-0000-7000-8000-0000000000f2'''
\set AJENO '''f1923000-0000-7000-8000-0000000000f3'''
\set COCINA '''f1923000-0000-7000-8000-0000000000f4'''

insert into public.tenant (id, name) values (:T, 'Apartados');
insert into public.location (tenant_id, id, name, timezone) values
  (:T, :L1, 'Centro', 'America/Mexico_City'), (:T, :L2, 'Norte', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U, 'Dueño');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :T, :L1, 'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('t1923'::bytea), 'hex'), :U);
insert into public.dining_area (id, tenant_id, location_id, name) values
  (:AREA, :T, :L1, 'Salón'), (:AREA2, :T, :L2, 'Terraza');
insert into public.dining_table (id, tenant_id, location_id, area_id, label, seats) values
  (:MESA7, :T, :L1, :AREA, '7', 4), (:NORTE, :T, :L2, :AREA2, '1', 2);
insert into public.staff (id, tenant_id, display_name, pos_role) values
  (:GERENTE, :T, 'Laura', 'manager'), (:MESERO, :T, 'Chuy', 'waiter'), (:AJENO, :T, 'Beto', 'manager'),
  (:COCINA, :T, 'Toño', 'kitchen');
insert into public.staff_location (tenant_id, staff_id, location_id) values
  (:T, :GERENTE, :L1), (:T, :MESERO, :L1), (:T, :AJENO, :L2), (:T, :COCINA, :L1);

create temp table seen as select coalesce(max(seq), 0) as after from public.sync_change where tenant_id = :T;

-- hold and clear ---------------------------------------------------------------------------------
select results_eq(
  $$select held, held_for, hold_name, applied from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', true,
      '21:00', 'García', now() - interval '10 minutes', 'f1923000-0000-7000-8000-0000000000f1', null)$$,
  $$values (true, '21:00', 'García', true)$$,
  'Laura holds Mesa 7 for 21:00, García: applied');
select ok((select count(*) from public.sync_change c where c.tenant_id = :T and c.entity_id = :MESA7
           and c.entity_type = 'table' and c.seq > (select after from seen)) > 0,
  'the table is in the devices'' next pull');
select is((select count(*)::int from public.audit_log where entity_id = :MESA7 and action = 'table.hold_set'),
  1, 'one audit row');
select ok((select (after ->> 'has_name')::boolean and not (after::text like '%García%')
           from public.audit_log where entity_id = :MESA7 and action = 'table.hold_set'),
  'the audit row says there is a name and never carries it');
select results_eq(
  $$select held, applied from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', false,
      null, null, now() - interval '20 minutes', 'f1923000-0000-7000-8000-0000000000f2', null)$$,
  $$values (true, false)$$, 'an older clear arrives last: it loses and says what stands');
select results_eq(
  $$select held, held_for, hold_name, hold_by, applied from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', false,
      null, null, now() - interval '1 minute', 'f1923000-0000-7000-8000-0000000000f2', null)$$,
  $$values (false, null::text, null::text, 'f1923000-0000-7000-8000-0000000000f2'::uuid, true)$$,
  'Don Chuy seats it later: the hold is off, with no hour or name left');
select is((select applied from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', false,
      null, null, now() - interval '1 minute', 'f1923000-0000-7000-8000-0000000000f2', null)),
  true, 'sent twice: the same answer');
select is((select count(*)::int from public.audit_log where entity_id = :MESA7 and action = 'table.hold_set'),
  2, 'and no third audit row');

-- ties pick the same one in any order --------------------------------------------------------------
select is((select applied from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', true,
      '21:00', 'Ávila', now() - interval '1 minute', 'f1923000-0000-7000-8000-0000000000f2', null)),
  true, 'equal clock: a hold beats the clear');
select is((select applied from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', true,
      '21:00', 'Zapata', now() - interval '1 minute', 'f1923000-0000-7000-8000-0000000000f2', null)),
  false, 'equal clock and hour: "Ávila" beats "Zapata" by code point, as the vectors say');

-- out of service -----------------------------------------------------------------------------------
select results_eq(
  $$select out_of_service, held, applied from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'out_of_service',
      true, null, null, now() - interval '30 seconds', 'f1923000-0000-7000-8000-0000000000f1', null)$$,
  $$values (true, true, true)$$, 'Laura puts it out of service; the hold is its own fact and stays');
select throws_ok(
  $$select * from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'out_of_service',
      false, null, null, now(), 'f1923000-0000-7000-8000-0000000000f2', null)$$,
  '42501', null, 'a waiter may not put it back in service');
select is((select out_of_service from public.pos_table_mark where table_id = :MESA7), true,
  'and it stays out of service');
select is((select applied from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'out_of_service',
      false, null, null, now(), 'f1923000-0000-7000-8000-0000000000f1', null)), true,
  'the manager puts it back');

-- who, where, when ---------------------------------------------------------------------------------
select throws_ok(
  $$select * from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', true,
      null, null, now(), 'f1923000-0000-7000-8000-0000000000f4', null)$$,
  '42501', null, 'the kitchen (no pos.sell) may not hold a table');
select throws_ok(
  $$select * from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', true,
      null, null, now(), 'f1923000-0000-7000-8000-0000000000f3', null)$$,
  '42501', null, 'a manager of another location may not');
select throws_ok(
  $$select * from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b8', 'hold', true,
      null, null, now(), 'f1923000-0000-7000-8000-0000000000f1', null)$$,
  'P0002', null, 'a table of another location is not found');
select throws_ok(
  $$select * from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', true,
      null, null, now() + interval '10 minutes', 'f1923000-0000-7000-8000-0000000000f1', null)$$,
  '22023', null, 'a clock ahead of the server is refused');
select throws_ok(
  $$select * from app.pos_set_table_mark(
      'f1923000-0000-7000-8000-0000000000d1', 'f1923000-0000-7000-8000-0000000000b7', 'hold', true,
      null, repeat('x', 25), now(), 'f1923000-0000-7000-8000-0000000000f1', null)$$,
  '23514', null, 'a name past 24 characters is refused');

-- nobody but the backend reads it ------------------------------------------------------------------
select ok(not has_table_privilege('authenticated', 'public.pos_table_mark', 'select'),
  'the back office''s role cannot read the holds (the name is personal data)');
select ok(not has_function_privilege('authenticated',
  'app.pos_set_table_mark(uuid, uuid, text, boolean, text, text, timestamptz, uuid, uuid)', 'execute'),
  'only the backend writes them');

select * from finish();
rollback;
