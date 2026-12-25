-- #1496. Layer: push apply. A second receipt of a closed shift's left cash is stored and flagged
-- `duplicate_hand_in`; the push reads what the stored receipts received first
-- (supabase/migrations/20261225170000_pos_duplicate_hand_in.sql, contract v0.95.0).
begin;
select * from no_plan();

insert into public.tenant (id, name) values
  ('f1496000-0000-7000-8000-000000000000', 'Cortes'), ('f1496000-0000-7000-8000-000000000001', 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1496000-0000-7000-8000-000000000000', 'f1496000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f1496000-0000-7000-8000-000000000001', 'f1496000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f1496000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f1496000-0000-7000-8000-0000000000d1', 'f1496000-0000-7000-8000-000000000000', 'f1496000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1496'::bytea), 'hex'), 'f1496000-0000-7000-8000-00000000000e'),
  ('f1496000-0000-7000-8000-0000000000d2', 'f1496000-0000-7000-8000-000000000001', 'f1496000-0000-7000-8000-0000000000a2',
   'Caja 2', 'ios', '1.0.0', 'B', encode(sha256('d1496b'::bytea), 'hex'), 'f1496000-0000-7000-8000-00000000000e');
insert into public.staff (id, tenant_id, display_name, pos_role, is_active) values
  ('f1496000-0000-7000-8000-0000000000b1', 'f1496000-0000-7000-8000-000000000000', 'Beto', 'cashier', true),
  ('f1496000-0000-7000-8000-0000000000b2', 'f1496000-0000-7000-8000-000000000000', 'Ana', 'waiter', true);
insert into public.staff_location (tenant_id, staff_id, location_id) values
  ('f1496000-0000-7000-8000-000000000000', 'f1496000-0000-7000-8000-0000000000b1', 'f1496000-0000-7000-8000-0000000000a1'),
  ('f1496000-0000-7000-8000-000000000000', 'f1496000-0000-7000-8000-0000000000b2', 'f1496000-0000-7000-8000-0000000000a1');

select lives_ok($$select app.pos_push_write_shift('f1496000-0000-7000-8000-0000000000d1', jsonb_build_object(
    'id', 'f1496000-0000-7000-8000-00000000c002', 'location_id', 'f1496000-0000-7000-8000-0000000000a1',
    'device_id', 'f1496000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-04',
    'opened_at', '2026-12-04T14:00:00-06:00', 'opened_by', 'f1496000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'open', 'updated_at', '2026-12-04T14:00:00-06:00',
    'flags', '[]'::jsonb))$$, 'the next open shift is written');

create function pg_temp.movement(id text, amount bigint, flags text[] default '{}', corrects text default null)
returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', id, 'shift_id', 'f1496000-0000-7000-8000-00000000c002',
    'kind', case when corrects is null then 'cash_in' else 'correction' end, 'amount', amount,
    'reason_code', case when corrects is null then 'waiter_hand_in' else 'counted_wrong' end,
    'from_staff_id', case when corrects is null then 'f1496000-0000-7000-8000-0000000000b2' end,
    'from_shift_id', case when corrects is null then 'f1496000-0000-7000-8000-00000000c001' end,
    'corrects_id', corrects,
    'created_at', '2026-12-04T15:00:00-06:00', 'created_by', 'f1496000-0000-7000-8000-0000000000b1',
    'device_id', 'f1496000-0000-7000-8000-0000000000d1', 'flags', to_jsonb(flags))) $$;

select is((select count(*) from app.pos_push_left_received('f1496000-0000-7000-8000-0000000000d1',
             array['f1496000-0000-7000-8000-00000000c001'::uuid])), 0::bigint, 'nothing received yet');
select lives_ok($$select app.pos_push_write_cash_movement('f1496000-0000-7000-8000-0000000000d1',
                  pg_temp.movement('f1496000-0000-7000-8000-00000000e001', 13700))$$, 'a receipt is written');
select lives_ok($$select app.pos_push_write_cash_movement('f1496000-0000-7000-8000-0000000000d1',
                  pg_temp.movement('f1496000-0000-7000-8000-00000000e002', -3700,
                    corrects => 'f1496000-0000-7000-8000-00000000e001'))$$, 'and a correction of it');
select results_eq(
  $$select from_shift_id::text, from_staff_id::text, received
    from app.pos_push_left_received('f1496000-0000-7000-8000-0000000000d1',
                                    array['f1496000-0000-7000-8000-00000000c001'::uuid])$$,
  $$values ('f1496000-0000-7000-8000-00000000c001', 'f1496000-0000-7000-8000-0000000000b2', 10000::bigint)$$,
  'what the stored receipts of the closed shift received, the correction applied');
select lives_ok($$select app.pos_push_write_cash_movement('f1496000-0000-7000-8000-0000000000d1',
                  pg_temp.movement('f1496000-0000-7000-8000-00000000e003', 13700, array['duplicate_hand_in']))$$,
                'a second receipt of the same cash is stored with its flag');
select is((select flags from public.pos_cash_movement where id = 'f1496000-0000-7000-8000-00000000e003'),
          array['duplicate_hand_in'], 'and keeps it');
select is((select received from app.pos_push_left_received('f1496000-0000-7000-8000-0000000000d1',
             array['f1496000-0000-7000-8000-00000000c001'::uuid])), 23700::bigint, 'both receipts count');
select is((select count(*) from app.pos_push_left_received('f1496000-0000-7000-8000-0000000000d2',
             array['f1496000-0000-7000-8000-00000000c001'::uuid])), 0::bigint,
          'another tenant''s device reads none of it');
select ok(has_function_privilege('service_role', 'app.pos_push_left_received(uuid, uuid[])', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_push_left_received(uuid, uuid[])', 'execute')
          and not has_function_privilege('anon', 'app.pos_push_left_received(uuid, uuid[])', 'execute'),
          'only the backend runs it');

select * from finish();
rollback;
