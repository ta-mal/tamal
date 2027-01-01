-- TM-2138. Layer: push apply. app.pos_push_hold_receipts
-- (20261231140000_pos_push_hold_receipts.sql): the server's own receipt of each line's void and of
-- each `kitchen_fired` event ("Mandar ya"), for the paired device's location only; the tablet's
-- `at` is never what it answers.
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
values (:L1, :TA, :A1, :O1, :C1, :M1, 'Cerveza', 1, 3500, 0.16, now(), :U1, :U1, 3500, 0, 3500, 483),
       (:L2, :TB, :B1, :O2, :C2, :M1, 'Cerveza', 1, 3500, 0.16, now(), :U1, :U1, 3500, 0, 3500, 483),
       (:L3, :TA, :A1, :O1, :C1, :M1, 'Gringa', 1, 6500, 0.16, now(), :U1, :U1, 6500, 0, 6500, 897);
-- The tablet's clock says an hour ago (a slow clock); the server's row says now.
update public.pos_order_line set void_at = now() - interval '1 hour', void_by = :U1,
  void_reason_code = 'wrong_item', void_was_prepared = false
where id in (:L1, :L2);
insert into public.pos_order_event (id, tenant_id, location_id, order_id, kind, at, by, device_id, data)
values (:E1, :TA, :A1, :O1, 'kitchen_fired', now() - interval '1 hour', :U1, :U1, '{}'),
       (:E2, :TA, :A1, :O1, 'sent', now(), :U1, :U1, '{}'),
       (:E3, :TB, :B1, :O2, 'kitchen_fired', now(), :U1, :U1, '{}');

select is((select array_agg(r.id) from app.pos_push_hold_receipts(:D1, array[:O1::uuid, :O2::uuid]) r
           where r.kind = 'void'), array[:L1::uuid],
          'the device of here reads the void receipts of its own location''s voided lines only');
select is((select r.received_at from app.pos_push_hold_receipts(:D1, array[:O1::uuid]) r where r.id = :L1),
          now(), 'at the server''s receipt, not the tablet''s `void_at`');
select is((select array_agg(r.id) from app.pos_push_hold_receipts(:D1, array[:O1::uuid, :O2::uuid]) r
           where r.kind = 'event'), array[:E1::uuid], 'and its own kitchen_fired events only');
select is((select r.received_at from app.pos_push_hold_receipts(:D1, array[:O1::uuid]) r where r.id = :E1),
          (select e.created_at from public.pos_order_event e where e.id = :E1),
          'at the event row''s own time, not the tablet''s `at`');
select is((select count(*) from app.pos_push_hold_receipts(:D1, '{}')), 0::bigint, 'no order named, nothing read');
select ok(has_function_privilege('service_role', 'app.pos_push_hold_receipts(uuid, uuid[])', 'execute'),
          'the backend runs it');
select ok(not has_function_privilege('authenticated', 'app.pos_push_hold_receipts(uuid, uuid[])', 'execute')
          and not has_function_privilege('anon', 'app.pos_push_hold_receipts(uuid, uuid[])', 'execute'),
          'a session does not');

select * from finish();
rollback;
