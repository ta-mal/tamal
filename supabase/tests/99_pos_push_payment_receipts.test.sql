-- #1334. Layer: push apply. app.pos_push_payment_receipts (20261221120000_pos_push_payment_receipts.sql)
-- gives the push merge the server's own receipt of each stored payment, for the paired device's
-- location only: the tablet's `created_at_device` is never what it answers.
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
\set S1 '''5a5a5a5a-0000-7000-8000-000000000001'''
\set U1 '''11111111-1111-4111-8111-111111111111'''
\set D1 '''d1d1d1d1-0000-7000-8000-000000000001'''
\set P1 '''ababab01-0000-7000-8000-000000000001'''
\set P2 '''ababab01-0000-7000-8000-000000000002'''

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
-- The tablet's clock says an hour ago; the server's row says now.
insert into public.pos_payment (id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip,
                                created_at_device, created_by, device_id)
values (:P1, :TA, :A1, :O1, :C1, :S1, 'cash', 1000, 0, now() - interval '1 hour', :U1, :U1),
       (:P2, :TB, :B1, :O2, :C2, :S1, 'cash', 1000, 0, now() - interval '1 hour', :U1, :U1);

select is((select count(*) from app.pos_push_payment_receipts(:D1, array[:O1::uuid, :O2::uuid])), 1::bigint,
          'the device of here reads the receipt of its own location''s payment only');
select is((select r.received_at from app.pos_push_payment_receipts(:D1, array[:O1::uuid]) r where r.id = :P1),
          (select y.created_at from public.pos_payment y where y.id = :P1),
          'it is the row''s own time, not the tablet''s');
select isnt((select r.received_at from app.pos_push_payment_receipts(:D1, array[:O1::uuid]) r where r.id = :P1),
            (select y.created_at_device from public.pos_payment y where y.id = :P1), 'never the tablet''s date');
select is((select count(*) from app.pos_push_payment_receipts(:D1, '{}')), 0::bigint, 'no order named, nothing read');

-- The reversal's receipt: set once, with the reversal, by the server's clock, never by a device.
select is((select r.reversal_received_at from app.pos_push_payment_receipts(:D1, array[:O1::uuid]) r where r.id = :P1),
          null::timestamptz, 'a payment with no reversal has no reversal receipt');
update public.pos_payment set reversal_at = now() - interval '1 hour', reversal_by = :U1,
  reversal_reason_code = 'undo_charge' where id = :P1;
select is((select y.reversal_received_at from public.pos_payment y where y.id = :P1), now(),
          'the reversal is received now, whatever date the tablet put on it');
select throws_ok($$update public.pos_payment set reversal_received_at = '2000-01-01 00:00:00+00'
                    where id = 'ababab01-0000-7000-8000-000000000001'$$, '42501', null,
                 'a writer cannot move it afterwards');
select is((select r.reversal_received_at from app.pos_push_payment_receipts(:D1, array[:O1::uuid]) r where r.id = :P1),
          now(), 'and the function gives it');
select lives_ok($$update public.pos_payment set updated_at = now() where id = 'ababab01-0000-7000-8000-000000000001'$$,
                'a later write of the row');
select is((select y.reversal_received_at from public.pos_payment y where y.id = :P1), now(),
          'does not move it');
-- A reversal that replaces the held one is received now; the same one written again is not. (The
-- guard allows no such replacement from a writer today, so it is off here, and the stamp is off
-- while an old receipt is set up: this is the trigger's own rule.)
alter table public.pos_payment disable trigger guard_fact_update;
alter table public.pos_payment disable trigger stamp_reversal_received;
update public.pos_payment set reversal_received_at = now() - interval '2 hours' where id = :P1;
alter table public.pos_payment enable trigger stamp_reversal_received;
update public.pos_payment set reversal_note = reversal_note where id = :P1;
select is((select y.reversal_received_at from public.pos_payment y where y.id = :P1), now() - interval '2 hours',
          'the same reversal written again keeps its receipt');
update public.pos_payment set reversal_at = reversal_at - interval '1 minute' where id = :P1;
select is((select y.reversal_received_at from public.pos_payment y where y.id = :P1), now(),
          'another reversal in its place is received now');
alter table public.pos_payment disable trigger stamp_reversal_received;
update public.pos_payment set reversal_received_at = now() - interval '2 hours' where id = :P1;
alter table public.pos_payment enable trigger stamp_reversal_received;
update public.pos_payment set reversal_note = 'otra nota' where id = :P1;
alter table public.pos_payment enable trigger guard_fact_update;
select is((select y.reversal_received_at from public.pos_payment y where y.id = :P1), now(),
          'one that differs only in its note too');
insert into public.pos_payment (id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip,
                                created_at_device, created_by, device_id, reversal_at, reversal_by, reversal_reason_code,
                                reversal_received_at)
values ('ababab01-0000-7000-8000-000000000003', :TA, :A1, :O1, :C1, :S1, 'cash', 500, 0, now(), :U1, :U1,
        now(), :U1, 'undo_charge', '2000-01-01 00:00:00+00');
select is((select y.reversal_received_at from public.pos_payment y where y.id = 'ababab01-0000-7000-8000-000000000003'),
          now(), 'a payment stored with its reversal gets the receipt too');
select ok(has_function_privilege('service_role', 'app.pos_push_payment_receipts(uuid, uuid[])', 'execute'),
          'the backend runs it');
select ok(not has_function_privilege('authenticated', 'app.pos_push_payment_receipts(uuid, uuid[])', 'execute')
          and not has_function_privilege('anon', 'app.pos_push_payment_receipts(uuid, uuid[])', 'execute'),
          'a session does not');

select * from finish();
rollback;
