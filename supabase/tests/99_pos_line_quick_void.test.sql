-- #2049. Layer: push apply. `pos_order_line.sent_received_at`, `pos_order_line.void_quick` and
-- app.pos_push_quick_void_receipts (20261230080000_pos_line_quick_void.sql): the server's own
-- receipt of a line's send, never the tablet's `sent_at` nor a writer's value; the quick mark kept
-- with the void; the receipts read for the paired device's location only.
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
\set E4 '''eeeeeeee-0000-7000-8000-000000000004'''

insert into public.tenant (id, name) values (:TA, 'Tenant A'), (:TB, 'Tenant B');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TB, :B1, 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U1, 'Mesera');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :TA, :A1, 'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1'::bytea), 'hex'), :U1);
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, change_seq)
values (:O1, :TA, :A1, '2027-01-01', 'A-1', 'takeout', now(), :U1, :U1, :U1, now(), 0),
       (:O2, :TB, :B1, '2027-01-01', 'B-1', 'takeout', now(), :U1, :U1, :U1, now(), 0);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq)
values (:C1, :TA, :A1, :O1, 1), (:C2, :TB, :B1, :O2, 1);
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax,
                                   sent_received_at)
values (:L1, :TA, :A1, :O1, :C1, :M1, 'Cerveza', 1, 4500, 0.16, now(), :U1, :U1, 4500, 0, 4500, 621, null),
       (:L2, :TB, :B1, :O2, :C2, :M1, 'Cerveza', 1, 4500, 0.16, now(), :U1, :U1, 4500, 0, 4500, 621,
        '2000-01-01 00:00:00+00');

select is((select l.sent_received_at from public.pos_order_line l where l.id = :L1), null::timestamptz,
          'a line not sent has no send receipt');
select is((select l.sent_received_at from public.pos_order_line l where l.id = :L2), null::timestamptz,
          'nor one a writer gave it');
-- The tablet's clock says an hour from now (a fast clock); the server's row says now.
update public.pos_order_line set sent_at = now() + interval '1 hour' where id in (:L1, :L2);
select is((select l.sent_received_at from public.pos_order_line l where l.id = :L1), now(),
          'the send is received now, whatever date the tablet put on it');
select throws_ok($$update public.pos_order_line set sent_received_at = '2000-01-01 00:00:00+00'
                    where id = '1e1e1e1e-0000-7000-8000-000000000001'$$, '42501', null,
                 'a writer cannot move it afterwards');
-- An old receipt is set up with the guard and the stamp off (no writer can do this).
set constraints all immediate;
alter table public.pos_order_line disable trigger guard_fact_update;
alter table public.pos_order_line disable trigger stamp_sent_received;
update public.pos_order_line set sent_received_at = now() - interval '2 hours' where id = :L1;
alter table public.pos_order_line enable trigger stamp_sent_received;
alter table public.pos_order_line enable trigger guard_fact_update;
update public.pos_order_line set updated_at = now(), check_id = check_id where id = :L1;
select is((select l.sent_received_at from public.pos_order_line l where l.id = :L1), now() - interval '2 hours',
          'a later write of the row does not move it');
update public.pos_order_line set sent_at = now() - interval '3 hours' where id = :L1;
select is((select l.sent_received_at from public.pos_order_line l where l.id = :L1), now() - interval '2 hours',
          'nor does an earlier `sent_at`: the first receipt stands');
-- A line sent before the migration has no receipt, and its next write stamps none (a late stamp
-- would read an old send as a fresh one).
alter table public.pos_order_line disable trigger guard_fact_update;
alter table public.pos_order_line disable trigger stamp_sent_received;
update public.pos_order_line set sent_received_at = null where id = :L1;
alter table public.pos_order_line enable trigger stamp_sent_received;
alter table public.pos_order_line enable trigger guard_fact_update;
update public.pos_order_line set updated_at = now(), sent_at = sent_at where id = :L1;
select is((select l.sent_received_at from public.pos_order_line l where l.id = :L1), null::timestamptz,
          'a line sent before the receipts were kept stays without one');
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax,
                                   sent_at, sent_received_at)
values (:L3, :TA, :A1, :O1, :C1, :M1, 'Cerveza', 1, 4500, 0.16, now(), :U1, :U1, 4500, 0, 4500, 621,
        now() - interval '1 day', '2000-01-01 00:00:00+00');
select is((select l.sent_received_at from public.pos_order_line l where l.id = :L3), now(),
          'a line stored already sent gets the receipt too, never the writer''s');

-- The quick mark is part of the void.
select is((select l.void_quick from public.pos_order_line l where l.id = :L3), false, 'a line with no void is not quick');
select throws_ok($$update public.pos_order_line set void_quick = true
                    where id = '1e1e1e1e-0000-7000-8000-000000000003'$$, '23514', null,
                 'a quick mark needs a void');
update public.pos_order_line set void_at = now(), void_by = :U1, void_reason_code = 'wrong_item',
  void_was_prepared = false, void_quick = true
where id = :L3;
select is((select l.void_quick from public.pos_order_line l where l.id = :L3), true, 'set with the void');
select throws_ok($$update public.pos_order_line set void_at = now() + interval '1 minute', void_quick = false
                    where id = '1e1e1e1e-0000-7000-8000-000000000003'$$, '42501', null,
                 'and kept with it, like the other void columns: a later void cannot take it off');
select throws_ok($$update public.pos_order_line set void_at = null, void_by = null, void_reason_code = null,
                      void_was_prepared = null, void_quick = false
                    where id = '1e1e1e1e-0000-7000-8000-000000000003'$$, '42501', null,
                 'nor clearing the void');
alter table public.pos_order_line disable trigger guard_fact_update;
alter table public.pos_order_line disable trigger stamp_void_received;
update public.pos_order_line set void_received_at = now() - interval '2 hours' where id = :L3;
alter table public.pos_order_line enable trigger stamp_void_received;
alter table public.pos_order_line enable trigger guard_fact_update;
update public.pos_order_line set void_at = void_at - interval '1 second', void_quick = false where id = :L3;
select is((select l.void_quick from public.pos_order_line l where l.id = :L3), false,
          'a proven earlier void replaces it, mark and all');
select is((select l.void_received_at from public.pos_order_line l where l.id = :L3), now(),
          'and is a new receipt of the void');
alter table public.pos_order_line disable trigger guard_fact_update;
alter table public.pos_order_line disable trigger stamp_void_received;
update public.pos_order_line set void_received_at = now() - interval '2 hours' where id = :L3;
alter table public.pos_order_line enable trigger stamp_void_received;
alter table public.pos_order_line enable trigger guard_fact_update;
update public.pos_order_line set void_quick = true, void_at = void_at where id = :L3;
select is((select l.void_received_at from public.pos_order_line l where l.id = :L3), now(),
          'one at the same instant that differs only by the mark is a new receipt too');

-- The order's document answers the mark.
select is((app.pos_order_document(:TA, :O1) -> 'lines') @> jsonb_build_array(jsonb_build_object(
             'id', :L3::uuid, 'void', jsonb_build_object('quick', true))), true,
          'the order''s document says the void is quick');

insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax,
                                   sent_at)
values (:L4, :TA, :A1, :O1, :C1, :M1, 'Cerveza', 1, 4500, 0.16, now(), :U1, :U1, 4500, 0, 4500, 621, now());
insert into public.pos_order_event (id, tenant_id, location_id, order_id, kind, at, by, device_id, data)
values (:E1, :TA, :A1, :O1, 'kitchen_ready', now() - interval '1 hour', :U1, :U1, '{}'),
       (:E2, :TA, :A1, :O1, 'sent', now(), :U1, :U1, '{}'),
       (:E3, :TB, :B1, :O2, 'served', now(), :U1, :U1, '{}'),
       (:E4, :TA, :A1, :O1, 'merged_in', now(), :U1, :U1, '{}');

select is((select array_agg(r.id order by r.id) from app.pos_push_quick_void_receipts(:D1, array[:O1::uuid, :O2::uuid]) r
           where r.kind = 'sent'),
          array[:L3::uuid, :L4::uuid], 'the device of here reads the send receipts of its own location''s sent lines only');
select is((select r.received_at from app.pos_push_quick_void_receipts(:D1, array[:O1::uuid]) r
           where r.kind = 'sent' and r.id = :L4),
          (select l.sent_received_at from public.pos_order_line l where l.id = :L4), 'the line''s receipt');
select is((select array_agg(r.id) from app.pos_push_quick_void_receipts(:D1, array[:O1::uuid, :O2::uuid]) r
           where r.kind = 'void'), array[:L3::uuid], 'the void receipts');
select is((select array_agg(r.id order by r.id) from app.pos_push_quick_void_receipts(:D1, array[:O1::uuid, :O2::uuid]) r
           where r.kind = 'event'), array[:E1::uuid, :E4::uuid],
          'and its own events a quick void is weighed against, not a `sent` one');
select is((select r.received_at from app.pos_push_quick_void_receipts(:D1, array[:O1::uuid]) r where r.id = :E1),
          (select e.created_at from public.pos_order_event e where e.id = :E1),
          'at the event row''s own time, not the tablet''s `at`');
select is((select count(*) from app.pos_push_quick_void_receipts(:D1, '{}')), 0::bigint, 'no order named, nothing read');
select ok(has_function_privilege('service_role', 'app.pos_push_quick_void_receipts(uuid, uuid[])', 'execute'),
          'the backend runs it');
select ok(not has_function_privilege('authenticated', 'app.pos_push_quick_void_receipts(uuid, uuid[])', 'execute')
          and not has_function_privilege('anon', 'app.pos_push_quick_void_receipts(uuid, uuid[])', 'execute'),
          'a session does not');

select * from finish();
rollback;
