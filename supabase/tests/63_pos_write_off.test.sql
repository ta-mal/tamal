-- #1502. Layer: push apply. A manager's write-off of a closed shift's left cash is stored as its
-- own cash movement (`write_off`, naming the waiter and the closed shift), and the push reads it as
-- accounted for beside the receipts
-- (supabase/migrations/20261225180000_pos_write_off_kind.sql, 20261225180100_pos_write_off.sql,
-- contract v0.96.0).
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f1502000-0000-7000-8000-000000000000', 'Cortes');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1502000-0000-7000-8000-000000000000', 'f1502000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f1502000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f1502000-0000-7000-8000-0000000000d1', 'f1502000-0000-7000-8000-000000000000', 'f1502000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1502'::bytea), 'hex'), 'f1502000-0000-7000-8000-00000000000e');
insert into public.staff (id, tenant_id, display_name, pos_role, is_active) values
  ('f1502000-0000-7000-8000-0000000000b1', 'f1502000-0000-7000-8000-000000000000', 'Gerente', 'manager', true),
  ('f1502000-0000-7000-8000-0000000000b2', 'f1502000-0000-7000-8000-000000000000', 'Ana', 'waiter', true);
insert into public.staff_location (tenant_id, staff_id, location_id) values
  ('f1502000-0000-7000-8000-000000000000', 'f1502000-0000-7000-8000-0000000000b1', 'f1502000-0000-7000-8000-0000000000a1'),
  ('f1502000-0000-7000-8000-000000000000', 'f1502000-0000-7000-8000-0000000000b2', 'f1502000-0000-7000-8000-0000000000a1');

select lives_ok($$select app.pos_push_write_shift('f1502000-0000-7000-8000-0000000000d1', jsonb_build_object(
    'id', 'f1502000-0000-7000-8000-00000000c002', 'location_id', 'f1502000-0000-7000-8000-0000000000a1',
    'device_id', 'f1502000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-04',
    'opened_at', '2026-12-04T14:00:00-06:00', 'opened_by', 'f1502000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'open', 'updated_at', '2026-12-04T14:00:00-06:00',
    'flags', '[]'::jsonb))$$, 'the next open shift is written');

create function pg_temp.movement(id text, kind text, amount bigint, flags text[] default '{}')
returns jsonb language sql as $$
  select jsonb_build_object(
    'id', id, 'shift_id', 'f1502000-0000-7000-8000-00000000c002', 'kind', kind, 'amount', amount,
    'reason_code', case when kind = 'write_off' then 'write_off_left' else 'waiter_hand_in' end,
    'from_staff_id', 'f1502000-0000-7000-8000-0000000000b2',
    'from_shift_id', 'f1502000-0000-7000-8000-00000000c001',
    'created_at', '2026-12-04T15:00:00-06:00', 'created_by', 'f1502000-0000-7000-8000-0000000000b1',
    'device_id', 'f1502000-0000-7000-8000-0000000000d1', 'flags', to_jsonb(flags)) $$;

select lives_ok($$select app.pos_push_write_cash_movement('f1502000-0000-7000-8000-0000000000d1',
                  pg_temp.movement('f1502000-0000-7000-8000-00000000e001', 'cash_in', 3000))$$,
                'a receipt of part of it is written');
select lives_ok($$select app.pos_push_write_cash_movement('f1502000-0000-7000-8000-0000000000d1',
                  pg_temp.movement('f1502000-0000-7000-8000-00000000e002', 'write_off', 10000))$$,
                'a write-off of the rest is written');
select results_eq(
  $$select kind::text, amount, reason_code, from_staff_id::text, from_shift_id::text
    from public.pos_cash_movement where id = 'f1502000-0000-7000-8000-00000000e002'$$,
  $$values ('write_off', 10000::bigint, 'write_off_left', 'f1502000-0000-7000-8000-0000000000b2',
            'f1502000-0000-7000-8000-00000000c001')$$,
  'its own fact: the amount, the reason, the waiter and the closed shift');
select is((app.pos_cash_movement_document('f1502000-0000-7000-8000-000000000000',
             'f1502000-0000-7000-8000-00000000e002') ->> 'kind'), 'write_off',
          'and the document a device reads back says so');
select is((select received from app.pos_push_left_received('f1502000-0000-7000-8000-0000000000d1',
             array['f1502000-0000-7000-8000-00000000c001'::uuid])), 13000::bigint,
          'the push reads the receipt and the write-off as accounted for');
-- security review: a write-off the server held as not a manager's writes off nothing, and a
-- correction of one changes nothing owed
select lives_ok($$select app.pos_push_write_cash_movement('f1502000-0000-7000-8000-0000000000d1',
                  pg_temp.movement('f1502000-0000-7000-8000-00000000e003', 'write_off', 5000,
                                   array['permission_missing']))$$,
                'a held write-off is written');
select lives_ok($$select app.pos_push_write_cash_movement('f1502000-0000-7000-8000-0000000000d1',
                  pg_temp.movement('f1502000-0000-7000-8000-00000000e004', 'write_off', 700,
                                   array['identity_unverified']))$$,
                'and one of nobody proven');
select lives_ok($$select app.pos_push_write_cash_movement('f1502000-0000-7000-8000-0000000000d1',
                  pg_temp.movement('f1502000-0000-7000-8000-00000000e005', 'correction', -10000)
                  - 'from_staff_id' - 'from_shift_id'
                  || '{"reason_code": "counted_wrong",
                       "corrects_id": "f1502000-0000-7000-8000-00000000e002"}'::jsonb)$$,
                'a correction of a write-off is written');
select is((select received from app.pos_push_left_received('f1502000-0000-7000-8000-0000000000d1',
             array['f1502000-0000-7000-8000-00000000c001'::uuid])), 13000::bigint,
          'none of them changes what the push reads as accounted for');

select throws_ok($$insert into public.pos_cash_movement
    (tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, device_id, change_seq)
  values ('f1502000-0000-7000-8000-000000000000', 'f1502000-0000-7000-8000-0000000000a1',
          'f1502000-0000-7000-8000-00000000c002', 'write_off', 100, 'write_off_left', now(),
          'f1502000-0000-7000-8000-0000000000b1', 'f1502000-0000-7000-8000-0000000000d1', 1)$$,
  '23514', null, 'a write-off that names no waiter or closed shift is no row');
select throws_ok($$insert into public.pos_cash_movement
    (tenant_id, location_id, shift_id, kind, amount, reason_code, from_staff_id, created_at_device, created_by, device_id, change_seq)
  values ('f1502000-0000-7000-8000-000000000000', 'f1502000-0000-7000-8000-0000000000a1',
          'f1502000-0000-7000-8000-00000000c002', 'cash_out', 100, 'supplies',
          'f1502000-0000-7000-8000-0000000000b2', now(),
          'f1502000-0000-7000-8000-0000000000b1', 'f1502000-0000-7000-8000-0000000000d1', 1)$$,
  '23514', null, 'a waiter is still named only by a cash_in or a write_off');

select * from finish();
rollback;
