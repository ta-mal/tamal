-- #1475, #1485, #1487. Layer: push apply. A waiter's receipt names the payments it covers, a
-- reversal the device it was made on, and the push's context knows deactivated staff
-- (supabase/migrations/20261225130000_pos_waiter_cash_leftovers.sql, contract v0.93.0
-- CashMovement.covers_payment_ids, PaymentReversal.device_id).
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f1475000-0000-7000-8000-000000000000', 'Entregas');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1475000-0000-7000-8000-000000000000', 'f1475000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f1475000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f1475000-0000-7000-8000-0000000000d1', 'f1475000-0000-7000-8000-000000000000', 'f1475000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1475'::bytea), 'hex'), 'f1475000-0000-7000-8000-00000000000e');
insert into public.staff (id, tenant_id, display_name, pos_role, is_active) values
  ('f1475000-0000-7000-8000-0000000000b1', 'f1475000-0000-7000-8000-000000000000', 'Ana', 'waiter', true),
  ('f1475000-0000-7000-8000-0000000000b2', 'f1475000-0000-7000-8000-000000000000', 'Pedro', 'waiter', false),
  ('f1475000-0000-7000-8000-0000000000b3', 'f1475000-0000-7000-8000-000000000000', 'Otro lugar', 'waiter', false);
insert into public.staff_location (tenant_id, staff_id, location_id) values
  ('f1475000-0000-7000-8000-000000000000', 'f1475000-0000-7000-8000-0000000000b1', 'f1475000-0000-7000-8000-0000000000a1'),
  ('f1475000-0000-7000-8000-000000000000', 'f1475000-0000-7000-8000-0000000000b2', 'f1475000-0000-7000-8000-0000000000a1');

select lives_ok($$select app.pos_push_write_shift('f1475000-0000-7000-8000-0000000000d1', jsonb_build_object(
    'id', 'f1475000-0000-7000-8000-00000000c001', 'location_id', 'f1475000-0000-7000-8000-0000000000a1',
    'device_id', 'f1475000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-03',
    'opened_at', '2026-12-03T14:00:00-06:00', 'opened_by', 'f1475000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'open', 'updated_at', '2026-12-03T14:00:00-06:00',
    'flags', '[]'::jsonb))$$, 'an open shift is written');

-- A receipt as the merge returns it; `covers` sql null leaves the key out (from before v0.93.0).
create function pg_temp.receipt(id text, covers jsonb, staff text default 'f1475000-0000-7000-8000-0000000000b2')
returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', id, 'shift_id', 'f1475000-0000-7000-8000-00000000c001', 'kind', 'cash_in', 'amount', 10000,
    'reason_code', 'waiter_hand_in', 'from_staff_id', staff, 'covers_payment_ids', covers,
    'created_at', '2026-12-03T15:00:00-06:00', 'created_by', 'f1475000-0000-7000-8000-0000000000b1',
    'device_id', 'f1475000-0000-7000-8000-0000000000d1', 'flags', '[]'::jsonb)) $$;
create function pg_temp.covers(id text) returns jsonb language sql as $$
  select app.pos_cash_movement_document('f1475000-0000-7000-8000-000000000000', id::uuid) -> 'covers_payment_ids' $$;

select lives_ok($$select app.pos_push_write_cash_movement('f1475000-0000-7000-8000-0000000000d1',
                  pg_temp.receipt('f1475000-0000-7000-8000-00000000e001',
                    '["f1475000-0000-7000-8000-00000000f001", "f1475000-0000-7000-8000-00000000f002"]'))$$,
                'a receipt that names its payments is written');
select is(pg_temp.covers('f1475000-0000-7000-8000-00000000e001'),
          '["f1475000-0000-7000-8000-00000000f001", "f1475000-0000-7000-8000-00000000f002"]'::jsonb,
          'and the document gives them back');
select lives_ok($$select app.pos_push_write_cash_movement('f1475000-0000-7000-8000-0000000000d1',
                  pg_temp.receipt('f1475000-0000-7000-8000-00000000e002', '[]'))$$,
                'a receipt that covers no new payment is written');
select is(pg_temp.covers('f1475000-0000-7000-8000-00000000e002'), '[]'::jsonb, 'and stays an empty list');
select lives_ok($$select app.pos_push_write_cash_movement('f1475000-0000-7000-8000-0000000000d1',
                  pg_temp.receipt('f1475000-0000-7000-8000-00000000e003', null))$$,
                'a receipt from before v0.93.0 is written');
select is(pg_temp.covers('f1475000-0000-7000-8000-00000000e003'), 'null'::jsonb, 'and names none');
select throws_ok($$select app.pos_push_write_cash_movement('f1475000-0000-7000-8000-0000000000d1',
                   pg_temp.receipt('f1475000-0000-7000-8000-00000000e004', '[]', null))$$,
                 '23514', null, 'only a waiter''s receipt names payments');
select throws_ok($$select app.pos_push_write_cash_movement('f1475000-0000-7000-8000-0000000000d1',
                   pg_temp.receipt('f1475000-0000-7000-8000-00000000e005',
                     (select jsonb_agg(gen_random_uuid()) from generate_series(1, 501))))$$,
                 '23514', null, 'and at most 500 of them');

select ok(pg_get_triggerdef((select oid from pg_trigger
                             where tgname = 'guard_fact_update' and tgrelid = 'public.pos_payment'::regclass))
            like '%reversal_note,reversal_device_id%',
          'the reversal''s device is set once, with the reversal');
select is((select pg_get_constraintdef(oid) from pg_constraint
            where conname = 'pos_payment_reversal_device_with_reversal'),
          'CHECK (((reversal_device_id IS NULL) OR (reversal_at IS NOT NULL)))',
          'a payment with no reversal names no reversal device');

-- TODO: #1490 a deactivated waiter of another tenant is never in this location's context
select is((select array_agg(id order by id) from app.pos_push_context('f1475000-0000-7000-8000-0000000000d1',
             '{}'::uuid[], now(), now()) where kind = 'former_staff'),
          array['f1475000-0000-7000-8000-0000000000b2'::uuid],
          'the push knows the location''s deactivated staff, and only theirs');
select is((select value from app.pos_push_context('f1475000-0000-7000-8000-0000000000d1',
             '{}'::uuid[], now(), now()) where kind = 'former_staff'),
          'waiter', 'with their role');
select is((select count(*)::int from app.pos_push_context('f1475000-0000-7000-8000-0000000000d1',
             '{}'::uuid[], now(), now()) where kind = 'staff' and id = 'f1475000-0000-7000-8000-0000000000b2'),
          0, 'never as active staff');

select * from finish();
rollback;
