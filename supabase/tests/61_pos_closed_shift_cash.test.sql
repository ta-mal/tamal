-- #1487. Layer: push apply. A receipt in a later shift names the closed shift whose left cash it
-- receives (supabase/migrations/20261225150000_pos_closed_shift_cash.sql, contract v0.94.0
-- CashMovement.from_shift_id).
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f1487000-0000-7000-8000-000000000000', 'Cortes');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1487000-0000-7000-8000-000000000000', 'f1487000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f1487000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f1487000-0000-7000-8000-0000000000d1', 'f1487000-0000-7000-8000-000000000000', 'f1487000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1487'::bytea), 'hex'), 'f1487000-0000-7000-8000-00000000000e');
insert into public.staff (id, tenant_id, display_name, pos_role, is_active) values
  ('f1487000-0000-7000-8000-0000000000b1', 'f1487000-0000-7000-8000-000000000000', 'Beto', 'cashier', true),
  ('f1487000-0000-7000-8000-0000000000b2', 'f1487000-0000-7000-8000-000000000000', 'Ana', 'waiter', true);
insert into public.staff_location (tenant_id, staff_id, location_id) values
  ('f1487000-0000-7000-8000-000000000000', 'f1487000-0000-7000-8000-0000000000b1', 'f1487000-0000-7000-8000-0000000000a1'),
  ('f1487000-0000-7000-8000-000000000000', 'f1487000-0000-7000-8000-0000000000b2', 'f1487000-0000-7000-8000-0000000000a1');

select lives_ok($$select app.pos_push_write_shift('f1487000-0000-7000-8000-0000000000d1', jsonb_build_object(
    'id', 'f1487000-0000-7000-8000-00000000c002', 'location_id', 'f1487000-0000-7000-8000-0000000000a1',
    'device_id', 'f1487000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-04',
    'opened_at', '2026-12-04T14:00:00-06:00', 'opened_by', 'f1487000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'open', 'updated_at', '2026-12-04T14:00:00-06:00',
    'flags', '[]'::jsonb))$$, 'the next open shift is written');

-- A receipt in the open shift; `from_shift` sql null leaves the key out (from before v0.94.0).
create function pg_temp.receipt(id text, from_shift text,
                                staff text default 'f1487000-0000-7000-8000-0000000000b2',
                                covers jsonb default null)
returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', id, 'shift_id', 'f1487000-0000-7000-8000-00000000c002', 'kind', 'cash_in', 'amount', 13700,
    'reason_code', 'waiter_hand_in', 'from_staff_id', staff, 'from_shift_id', from_shift,
    'covers_payment_ids', covers,
    'created_at', '2026-12-04T15:00:00-06:00', 'created_by', 'f1487000-0000-7000-8000-0000000000b1',
    'device_id', 'f1487000-0000-7000-8000-0000000000d1', 'flags', '[]'::jsonb)) $$;
create function pg_temp.from_shift(id text) returns jsonb language sql as $$
  select app.pos_cash_movement_document('f1487000-0000-7000-8000-000000000000', id::uuid) -> 'from_shift_id' $$;

select lives_ok($$select app.pos_push_write_cash_movement('f1487000-0000-7000-8000-0000000000d1',
                  pg_temp.receipt('f1487000-0000-7000-8000-00000000e001', 'f1487000-0000-7000-8000-00000000c001'))$$,
                'a receipt of a closed shift''s cash is written');
select is(pg_temp.from_shift('f1487000-0000-7000-8000-00000000e001'),
          '"f1487000-0000-7000-8000-00000000c001"'::jsonb, 'and the document names the closed shift');
select lives_ok($$select app.pos_push_write_cash_movement('f1487000-0000-7000-8000-0000000000d1',
                  pg_temp.receipt('f1487000-0000-7000-8000-00000000e002', null))$$,
                'a receipt from before v0.94.0 is written');
select is(pg_temp.from_shift('f1487000-0000-7000-8000-00000000e002'), 'null'::jsonb, 'and names no closed shift');
select throws_ok($$select app.pos_push_write_cash_movement('f1487000-0000-7000-8000-0000000000d1',
                   pg_temp.receipt('f1487000-0000-7000-8000-00000000e003', 'f1487000-0000-7000-8000-00000000c001', null))$$,
                 '23514', null, 'only a waiter''s receipt names a closed shift');
-- TM-1511: a cash_in may name another open shift together with the payments it covers
select lives_ok($$select app.pos_push_write_cash_movement('f1487000-0000-7000-8000-0000000000d1',
                   pg_temp.receipt('f1487000-0000-7000-8000-00000000e004', 'f1487000-0000-7000-8000-00000000c001',
                     covers => '[]'))$$,
                 'and, since TM-1511, with the payments it covers');
select throws_ok($$select app.pos_push_write_cash_movement('f1487000-0000-7000-8000-0000000000d1',
                   pg_temp.receipt('f1487000-0000-7000-8000-00000000e005', 'f1487000-0000-7000-8000-00000000c002'))$$,
                 '23514', null, 'and never its own shift');
select ok(exists(select 1 from pg_indexes where indexname = 'pos_cash_movement_from_shift_idx'),
          'a closed shift finds what later shifts received of it by index');

select * from finish();
rollback;
