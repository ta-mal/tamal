-- TM-1576. Layer: push apply. A payout of a waiter's card tips from the drawer (`tip_payout`)
-- names the waiter and at least one payment, and no other shift; app.pos_push_covered gives the
-- earliest receipt or payout per payment, a payout flagged or not
-- (supabase/migrations/20261226040100_pos_tip_payout.sql).
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f1576000-0000-7000-8000-000000000000', 'Propinas');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1576000-0000-7000-8000-000000000000', 'f1576000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f1576000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f1576000-0000-7000-8000-0000000000d1', 'f1576000-0000-7000-8000-000000000000', 'f1576000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1576a'::bytea), 'hex'), 'f1576000-0000-7000-8000-00000000000e');
insert into public.staff (id, tenant_id, display_name, pos_role, is_active) values
  ('f1576000-0000-7000-8000-0000000000b1', 'f1576000-0000-7000-8000-000000000000', 'Beto', 'cashier', true),
  ('f1576000-0000-7000-8000-0000000000b2', 'f1576000-0000-7000-8000-000000000000', 'Ana', 'waiter', true);
insert into public.staff_location (tenant_id, staff_id, location_id) values
  ('f1576000-0000-7000-8000-000000000000', 'f1576000-0000-7000-8000-0000000000b1', 'f1576000-0000-7000-8000-0000000000a1'),
  ('f1576000-0000-7000-8000-000000000000', 'f1576000-0000-7000-8000-0000000000b2', 'f1576000-0000-7000-8000-0000000000a1');

select lives_ok($$select app.pos_push_write_shift('f1576000-0000-7000-8000-0000000000d1',
  jsonb_build_object(
    'id', 'f1576000-0000-7000-8000-00000000c001', 'location_id', 'f1576000-0000-7000-8000-0000000000a1',
    'device_id', 'f1576000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-26',
    'opened_at', '2026-12-26T14:00:00-06:00', 'opened_by', 'f1576000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'open', 'updated_at', '2026-12-26T14:00:00-06:00',
    'flags', '[]'::jsonb))$$,
  'the drawer is written');

create function pg_temp.payout(id text, at_min int, covers text[],
                               from_staff text default 'f1576000-0000-7000-8000-0000000000b2',
                               from_shift text default null,
                               flags jsonb default '[]'::jsonb)
returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', id, 'shift_id', 'f1576000-0000-7000-8000-00000000c001', 'kind', 'tip_payout', 'amount', 3683,
    'reason_code', 'waiter_card_tips', 'from_staff_id', from_staff, 'from_shift_id', from_shift,
    'covers_payment_ids', to_jsonb(covers),
    'created_at', '2026-12-26T21:00:00-06:00'::timestamptz + make_interval(mins => at_min),
    'created_by', 'f1576000-0000-7000-8000-0000000000b1',
    'device_id', 'f1576000-0000-7000-8000-0000000000d1', 'flags', flags)) $$;

-- the shape
select lives_ok($$select app.pos_push_write_cash_movement('f1576000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1576000-0000-7000-8000-00000000e002', 20, array['f1576000-0000-7000-8000-0000000000f1']))$$,
  'a payout naming the waiter and a card payment is written');
select throws_ok($$select app.pos_push_write_cash_movement('f1576000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1576000-0000-7000-8000-00000000e003', 0, null))$$,
  '23514', null, 'a payout names at least one payment');
select throws_ok($$select app.pos_push_write_cash_movement('f1576000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1576000-0000-7000-8000-00000000e004', 0, array['f1576000-0000-7000-8000-0000000000f1'], null))$$,
  '23514', null, 'a payout names the waiter it paid');
select throws_ok($$select app.pos_push_write_cash_movement('f1576000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1576000-0000-7000-8000-00000000e005', 0, array['f1576000-0000-7000-8000-0000000000f1'],
                 'f1576000-0000-7000-8000-0000000000b2', 'f1576000-0000-7000-8000-00000000c001'))$$,
  '23514', null, 'a payout names no other shift');
select throws_ok($$select app.pos_push_write_cash_movement('f1576000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1576000-0000-7000-8000-00000000e006', 0, null) || '{"kind": "cash_out"}'::jsonb)$$,
  '23514', null, 'a cash_out still names no waiter');

-- the earliest standing payout per payment; one held as not a cashier's pays nothing
select lives_ok($$select app.pos_push_write_cash_movement('f1576000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1576000-0000-7000-8000-00000000e001', 10,
                 array['f1576000-0000-7000-8000-0000000000f1', 'f1576000-0000-7000-8000-0000000000f2'],
                 flags => '["permission_missing"]'::jsonb))$$,
  'an earlier payout of two payments, held as not a cashier''s, is written');
select lives_ok($$select app.pos_push_write_cash_movement('f1576000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1576000-0000-7000-8000-00000000e007', 30, array['f1576000-0000-7000-8000-0000000000f2']))$$,
  'and a later standing payout of the second');
select results_eq(
  $$select payment_id::text, movement_id::text from app.pos_push_covered('f1576000-0000-7000-8000-0000000000d1',
      array['f1576000-0000-7000-8000-0000000000f1', 'f1576000-0000-7000-8000-0000000000f2',
            'f1576000-0000-7000-8000-0000000000f3']::uuid[]) order by 1$$,
  $$values ('f1576000-0000-7000-8000-0000000000f1', 'f1576000-0000-7000-8000-00000000e002'),
           ('f1576000-0000-7000-8000-0000000000f2', 'f1576000-0000-7000-8000-00000000e007')$$,
  'the earliest standing payout per payment; the held one pays nothing; a payment nobody paid has no row');

-- grants unchanged
select ok(not has_function_privilege('anon', 'app.pos_push_covered(uuid, uuid[])', 'execute'),
          'anon cannot run it');
select ok(not has_function_privilege('authenticated', 'app.pos_push_covered(uuid, uuid[])', 'execute'),
          'nor authenticated');
select ok(has_function_privilege('service_role', 'app.pos_push_covered(uuid, uuid[])', 'execute'),
          'service_role can');

select * from finish();
rollback;
