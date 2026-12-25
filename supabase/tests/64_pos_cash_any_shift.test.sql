-- TM-1511. Layer: push apply. A cashier's receipt of a waiter's at-table cash charged in another
-- open shift (cash_in with from_shift_id and covers_payment_ids) is allowed; a write-off never
-- covers payments; app.pos_push_covered gives the earliest receipt per payment at the device's
-- location only (supabase/migrations/20261225190000_pos_cash_any_shift.sql).
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f1511000-0000-7000-8000-000000000000', 'Cortes');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1511000-0000-7000-8000-000000000000', 'f1511000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f1511000-0000-7000-8000-000000000000', 'f1511000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f1511000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f1511000-0000-7000-8000-0000000000d1', 'f1511000-0000-7000-8000-000000000000', 'f1511000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1511a'::bytea), 'hex'), 'f1511000-0000-7000-8000-00000000000e'),
  ('f1511000-0000-7000-8000-0000000000d2', 'f1511000-0000-7000-8000-000000000000', 'f1511000-0000-7000-8000-0000000000a2',
   'Caja 2', 'ios', '1.0.0', 'B', encode(sha256('d1511b'::bytea), 'hex'), 'f1511000-0000-7000-8000-00000000000e');
insert into public.staff (id, tenant_id, display_name, pos_role, is_active) values
  ('f1511000-0000-7000-8000-0000000000b1', 'f1511000-0000-7000-8000-000000000000', 'Gerente', 'manager', true),
  ('f1511000-0000-7000-8000-0000000000b2', 'f1511000-0000-7000-8000-000000000000', 'Ana', 'waiter', true);
insert into public.staff_location (tenant_id, staff_id, location_id) values
  ('f1511000-0000-7000-8000-000000000000', 'f1511000-0000-7000-8000-0000000000b1', 'f1511000-0000-7000-8000-0000000000a1'),
  ('f1511000-0000-7000-8000-000000000000', 'f1511000-0000-7000-8000-0000000000b2', 'f1511000-0000-7000-8000-0000000000a1'),
  ('f1511000-0000-7000-8000-000000000000', 'f1511000-0000-7000-8000-0000000000b1', 'f1511000-0000-7000-8000-0000000000a2');

create function pg_temp.shift(id text, dev text, loc text) returns jsonb language sql as $$
  select jsonb_build_object(
    'id', id, 'location_id', loc, 'device_id', dev, 'business_date', '2026-12-04',
    'opened_at', '2026-12-04T14:00:00-06:00', 'opened_by', 'f1511000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'open', 'updated_at', '2026-12-04T14:00:00-06:00',
    'flags', '[]'::jsonb) $$;

select lives_ok($$select app.pos_push_write_shift('f1511000-0000-7000-8000-0000000000d1',
  pg_temp.shift('f1511000-0000-7000-8000-00000000c001', 'f1511000-0000-7000-8000-0000000000d1', 'f1511000-0000-7000-8000-0000000000a1'))$$,
  'shift A is written');
select lives_ok($$select app.pos_push_write_shift('f1511000-0000-7000-8000-0000000000d1',
  pg_temp.shift('f1511000-0000-7000-8000-00000000c002', 'f1511000-0000-7000-8000-0000000000d1', 'f1511000-0000-7000-8000-0000000000a1'))$$,
  'shift B is written');
select lives_ok($$select app.pos_push_write_shift('f1511000-0000-7000-8000-0000000000d2',
  pg_temp.shift('f1511000-0000-7000-8000-00000000c003', 'f1511000-0000-7000-8000-0000000000d2', 'f1511000-0000-7000-8000-0000000000a2'))$$,
  'and a shift of the other location');

create function pg_temp.movement(id text, kind text, shift text, at_min int, covers text[],
                                 from_shift text default 'f1511000-0000-7000-8000-00000000c001',
                                 dev text default 'f1511000-0000-7000-8000-0000000000d1')
returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', id, 'shift_id', shift, 'kind', kind, 'amount', 3000,
    'reason_code', case when kind = 'write_off' then 'write_off_left' else 'waiter_hand_in' end,
    'from_staff_id', 'f1511000-0000-7000-8000-0000000000b2', 'from_shift_id', from_shift,
    'covers_payment_ids', to_jsonb(covers),
    'created_at', '2026-12-04T15:00:00-06:00'::timestamptz + make_interval(mins => at_min),
    'created_by', 'f1511000-0000-7000-8000-0000000000b1', 'device_id', dev, 'flags', '[]'::jsonb)) $$;

-- the check
select lives_ok($$select app.pos_push_write_cash_movement('f1511000-0000-7000-8000-0000000000d1',
  pg_temp.movement('f1511000-0000-7000-8000-00000000e002', 'cash_in', 'f1511000-0000-7000-8000-00000000c002', 10,
                   array['f1511000-0000-7000-8000-0000000000f1']))$$,
  'a cash_in in B naming A and covering a payment is written');
select throws_ok($$select app.pos_push_write_cash_movement('f1511000-0000-7000-8000-0000000000d1',
  pg_temp.movement('f1511000-0000-7000-8000-00000000e003', 'write_off', 'f1511000-0000-7000-8000-00000000c002', 20,
                   array['f1511000-0000-7000-8000-0000000000f1']))$$,
  '23514', null, 'a write-off never covers payments');
select throws_ok($$select app.pos_push_write_cash_movement('f1511000-0000-7000-8000-0000000000d1',
  pg_temp.movement('f1511000-0000-7000-8000-00000000e004', 'cash_in', 'f1511000-0000-7000-8000-00000000c001', 20,
                   array['f1511000-0000-7000-8000-0000000000f1']))$$,
  '23514', null, 'and a receipt never names its own shift');

-- the earliest receipt per payment
select lives_ok($$select app.pos_push_write_cash_movement('f1511000-0000-7000-8000-0000000000d1',
  pg_temp.movement('f1511000-0000-7000-8000-00000000e001', 'cash_in', 'f1511000-0000-7000-8000-00000000c001', 30,
                   array['f1511000-0000-7000-8000-0000000000f1', 'f1511000-0000-7000-8000-0000000000f2'],
                   null))$$,
  'a later receipt of two payments, in A, is written');
select results_eq(
  $$select payment_id::text, movement_id::text from app.pos_push_covered('f1511000-0000-7000-8000-0000000000d1',
      array['f1511000-0000-7000-8000-0000000000f1', 'f1511000-0000-7000-8000-0000000000f2',
            'f1511000-0000-7000-8000-0000000000f3']::uuid[]) order by 1$$,
  $$values ('f1511000-0000-7000-8000-0000000000f1', 'f1511000-0000-7000-8000-00000000e002'),
           ('f1511000-0000-7000-8000-0000000000f2', 'f1511000-0000-7000-8000-00000000e001')$$,
  'the earliest receipt per payment; a payment nobody covers has no row');
select is_empty(
  $$select * from app.pos_push_covered('f1511000-0000-7000-8000-0000000000d2',
      array['f1511000-0000-7000-8000-0000000000f1']::uuid[])$$,
  'another location''s device sees none of them');
select is_empty(
  $$select * from app.pos_push_left_received('f1511000-0000-7000-8000-0000000000d1',
      array['f1511000-0000-7000-8000-00000000c001']::uuid[])$$,
  'a receipt that covers payments is no receipt of a closed shift''s left cash');

-- grants
select ok(not has_function_privilege('anon', 'app.pos_push_covered(uuid, uuid[])', 'execute'),
          'anon cannot run it');
select ok(not has_function_privilege('authenticated', 'app.pos_push_covered(uuid, uuid[])', 'execute'),
          'nor authenticated');
select ok(has_function_privilege('service_role', 'app.pos_push_covered(uuid, uuid[])', 'execute'),
          'service_role can');

select * from finish();
rollback;
