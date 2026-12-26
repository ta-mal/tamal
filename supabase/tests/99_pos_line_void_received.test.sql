-- #1539 items 4 and 7. Layer: push apply. `pos_order_line.void_received_at` and
-- app.pos_push_fold_receipts (20261226070000_pos_line_void_received.sql): the server's own
-- receipt of a line's void and of a `merged_in` event, for the paired device's location only;
-- the tablet's `void_at` is never what it answers.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000001'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set B1 '''b1b1b1b1-0000-7000-8000-000000000001'''
\set O1 '''0e0e0e0e-0000-7000-8000-000000000001'''
\set O2 '''0e0e0e0e-0000-7000-8000-000000000002'''
\set C1 '''c1c1c1c1-0000-7000-8000-000000000001'''
\set C2 '''c1c1c1c1-0000-7000-8000-000000000002'''
\set U1 '''11111111-1111-4111-8111-111111111111'''
\set D1 '''d1d1d1d1-0000-7000-8000-000000000001'''
\set M1 '''3e3e3e3e-0000-7000-8000-000000000001'''
\set L1 '''1e1e1e1e-0000-7000-8000-000000000001'''
\set L2 '''1e1e1e1e-0000-7000-8000-000000000002'''
\set L3 '''1e1e1e1e-0000-7000-8000-000000000003'''
\set L4 '''1e1e1e1e-0000-7000-8000-000000000004'''
\set E1 '''eeeeeeee-0000-7000-8000-000000000001'''
\set E2 '''eeeeeeee-0000-7000-8000-000000000002'''
\set E3 '''eeeeeeee-0000-7000-8000-000000000003'''

insert into public.tenant (id, name) values (:TA, 'Tenant A'), (:TB, 'Tenant B');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TB, :B1, 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U1, 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :TA, :A1, 'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1'::bytea), 'hex'), :U1);
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, change_seq)
values (:O1, :TA, :A1, '2027-01-01', 'A-1', 'takeout', now(), :U1, :U1, :U1, now(), 0),
       (:O2, :TB, :B1, '2027-01-01', 'B-1', 'takeout', now(), :U1, :U1, :U1, now(), 0);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq)
values (:C1, :TA, :A1, :O1, 1), (:C2, :TB, :B1, :O2, 1);
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax)
values (:L1, :TA, :A1, :O1, :C1, :M1, 'Taco', 1, 2800, 0.16, now(), :U1, :U1, 2800, 0, 2800, 386),
       (:L2, :TB, :B1, :O2, :C2, :M1, 'Taco', 1, 2800, 0.16, now(), :U1, :U1, 2800, 0, 2800, 386);

select is((select l.void_received_at from public.pos_order_line l where l.id = :L1), null::timestamptz,
          'a line with no void has no receipt');
-- The tablet's clock says an hour from now (a fast clock); the server's row says now.
update public.pos_order_line set void_at = now() + interval '1 hour', void_by = :U1,
  void_reason_code = 'wrong_item', void_was_prepared = false
where id in (:L1, :L2);
select is((select l.void_received_at from public.pos_order_line l where l.id = :L1), now(),
          'the void is received now, whatever date the tablet put on it');
select throws_ok($$update public.pos_order_line set void_received_at = '2000-01-01 00:00:00+00'
                    where id = '1e1e1e1e-0000-7000-8000-000000000001'$$, '42501', null,
                 'a writer cannot move it afterwards');
select lives_ok($$update public.pos_order_line set check_id = check_id, updated_at = now()
                  where id = '1e1e1e1e-0000-7000-8000-000000000001'$$, 'a later write of the row');
-- An old receipt is set up with the guard and the stamp off (no writer can do this).
set constraints all immediate;
alter table public.pos_order_line disable trigger guard_fact_update;
alter table public.pos_order_line disable trigger stamp_void_received;
update public.pos_order_line set void_received_at = now() - interval '2 hours' where id = :L1;
alter table public.pos_order_line enable trigger stamp_void_received;
alter table public.pos_order_line enable trigger guard_fact_update;
update public.pos_order_line set updated_at = now() where id = :L1;
select is((select l.void_received_at from public.pos_order_line l where l.id = :L1), now() - interval '2 hours',
          'does not move it');
update public.pos_order_line set void_at = void_at, void_note = void_note where id = :L1;
select is((select l.void_received_at from public.pos_order_line l where l.id = :L1), now() - interval '2 hours',
          'the same void written again keeps its receipt');
-- A proven earlier void replaces the held one (the guard lets an earlier `void_at` in, rule 2c):
-- it is received now, never with the older void's receipt.
update public.pos_order_line set void_at = void_at - interval '1 minute', void_authorized_by = :U1
where id = :L1;
select is((select l.void_received_at from public.pos_order_line l where l.id = :L1), now(),
          'a void that replaces the held one is received now');
alter table public.pos_order_line disable trigger guard_fact_update;
alter table public.pos_order_line disable trigger stamp_void_received;
update public.pos_order_line set void_received_at = now() - interval '2 hours' where id = :L1;
alter table public.pos_order_line enable trigger stamp_void_received;
alter table public.pos_order_line enable trigger guard_fact_update;
update public.pos_order_line set void_reason_code = 'other' where id = :L1;
select is((select l.void_received_at from public.pos_order_line l where l.id = :L1), now(),
          'one at the same instant with other words too');
-- A void stored before the migration has no receipt; its row's next write stamps that write's
-- time, a late bound.
alter table public.pos_order_line disable trigger guard_fact_update;
alter table public.pos_order_line disable trigger stamp_void_received;
update public.pos_order_line set void_received_at = null where id = :L1;
alter table public.pos_order_line enable trigger stamp_void_received;
alter table public.pos_order_line enable trigger guard_fact_update;
select is((select l.void_received_at from public.pos_order_line l where l.id = :L1), null::timestamptz,
          'a void kept from before has no receipt');
update public.pos_order_line set updated_at = now() where id = :L1;
select is((select l.void_received_at from public.pos_order_line l where l.id = :L1), now(),
          'until its row is next written');
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax,
                                   void_at, void_by, void_reason_code, void_was_prepared, void_received_at)
values (:L3, :TA, :A1, :O1, :C1, :M1, 'Taco', 1, 2800, 0.16, now(), :U1, :U1, 2800, 0, 2800, 386,
        now() - interval '1 day', :U1, 'merged', false, '2000-01-01 00:00:00+00'),
       (:L4, :TA, :A1, :O1, :C1, :M1, 'Taco', 1, 2800, 0.16, now(), :U1, :U1, 2800, 0, 2800, 386,
        null, null, null, null, '2000-01-01 00:00:00+00');
select is((select l.void_received_at from public.pos_order_line l where l.id = :L3), now(),
          'a line stored with its void gets the receipt too, never the writer''s');
select is((select l.void_received_at from public.pos_order_line l where l.id = :L4), null::timestamptz,
          'and one stored with no void gets none');

insert into public.pos_order_event (id, tenant_id, location_id, order_id, kind, at, by, device_id, data)
values (:E1, :TA, :A1, :O1, 'merged_in', now() - interval '1 hour', :U1, :U1, '{}'),
       (:E2, :TA, :A1, :O1, 'sent', now(), :U1, :U1, '{}'),
       (:E3, :TB, :B1, :O2, 'merged_in', now(), :U1, :U1, '{}');

select is((select count(*) from app.pos_push_fold_receipts(:D1, array[:O1::uuid, :O2::uuid]) r where r.kind = 'void'),
          2::bigint, 'the device of here reads the void receipts of its own location''s lines only, voided ones');
select is((select r.received_at from app.pos_push_fold_receipts(:D1, array[:O1::uuid]) r where r.id = :L1),
          (select l.void_received_at from public.pos_order_line l where l.id = :L1), 'the line''s receipt');
select is((select array_agg(r.id) from app.pos_push_fold_receipts(:D1, array[:O1::uuid, :O2::uuid]) r
           where r.kind = 'event'), array[:E1::uuid], 'and its own merged_in events only');
select is((select r.received_at from app.pos_push_fold_receipts(:D1, array[:O1::uuid]) r where r.id = :E1),
          (select e.created_at from public.pos_order_event e where e.id = :E1),
          'at the event row''s own time, not the tablet''s `at`');
select is((select count(*) from app.pos_push_fold_receipts(:D1, '{}')), 0::bigint, 'no order named, nothing read');
select ok(has_function_privilege('service_role', 'app.pos_push_fold_receipts(uuid, uuid[])', 'execute'),
          'the backend runs it');
select ok(not has_function_privilege('authenticated', 'app.pos_push_fold_receipts(uuid, uuid[])', 'execute')
          and not has_function_privilege('anon', 'app.pos_push_fold_receipts(uuid, uuid[])', 'execute'),
          'a session does not');

select * from finish();
rollback;
