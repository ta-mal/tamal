-- #1474. Layer: push apply. A close says the cash each waiter still held at the table
-- (supabase/migrations/20261225120000_pos_close_hand_ins_left.sql, contract v0.92.0
-- ShiftClose.hand_ins_left): the push stores it with the close, the document gives it back, it
-- changes only with the close, a close from before v0.92.0 or one that leaves nothing reads as an
-- empty list, and an open shift has none.
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f1474000-0000-7000-8000-000000000000', 'Entregas');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1474000-0000-7000-8000-000000000000', 'f1474000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f1474000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f1474000-0000-7000-8000-0000000000d1', 'f1474000-0000-7000-8000-000000000000', 'f1474000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1474'::bytea), 'hex'), 'f1474000-0000-7000-8000-00000000000e');

-- A closed shift as the merge returns it; `left_` null leaves the key out (a close from before v0.92.0).
create function pg_temp.closed(id text, left_ jsonb, at_ text default '2026-12-03T22:00:00-06:00') returns jsonb
language sql as $$
  select jsonb_build_object(
    'id', id, 'location_id', 'f1474000-0000-7000-8000-0000000000a1',
    'device_id', 'f1474000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-03',
    'opened_at', '2026-12-03T14:00:00-06:00', 'opened_by', 'f1474000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'closed', 'updated_at', '2026-12-03T22:00:00-06:00',
    'flags', '[]'::jsonb,
    'close', jsonb_strip_nulls(jsonb_build_object(
      'at', at_, 'by', 'f1474000-0000-7000-8000-0000000000b1',
      'counted', jsonb_build_array(jsonb_build_object('denomination', 100000, 'count', 1)),
      'counted_cash', 100000, 'expected_cash', 100000, 'difference', 0,
      'hand_ins_left', left_))) $$;
create function pg_temp.attempt(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return 'OK';
exception when others then
  return 'ERR ' || sqlstate;
end $$;

select lives_ok($$select app.pos_push_write_shift('f1474000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f1474000-0000-7000-8000-00000000c001',
                    '[{"staff_id": "f1474000-0000-7000-8000-0000000000b2", "amount": 13000}]'))$$,
                'a close that leaves a waiter''s cash is written');
select is((select close_hand_ins_left from public.pos_shift where id = 'f1474000-0000-7000-8000-00000000c001'),
          '[{"staff_id": "f1474000-0000-7000-8000-0000000000b2", "amount": 13000}]'::jsonb,
          'and stored with the close');
select is(app.pos_shift_document('f1474000-0000-7000-8000-000000000000', 'f1474000-0000-7000-8000-00000000c001')
            -> 'close' -> 'hand_ins_left',
          '[{"staff_id": "f1474000-0000-7000-8000-0000000000b2", "amount": 13000}]'::jsonb,
          'the document gives it back in the close');

select is(pg_temp.attempt($$update public.pos_shift set closed_at = '2026-12-03T23:00:00-06:00', close_hand_ins_left = '[]'
                            where id = 'f1474000-0000-7000-8000-00000000c001'$$),
          'ERR 42501', 'a later close changes nothing: it changes only with an earlier close');
select lives_ok($$select app.pos_push_write_shift('f1474000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f1474000-0000-7000-8000-00000000c001', '[]', '2026-12-03T21:00:00-06:00'))$$,
                'an earlier close that leaves nothing is pushed through the write');
select is((select close_hand_ins_left from public.pos_shift where id = 'f1474000-0000-7000-8000-00000000c001'),
          null::jsonb, 'and replaces the kept one: nothing left is stored as null');
select is(app.pos_shift_document('f1474000-0000-7000-8000-000000000000', 'f1474000-0000-7000-8000-00000000c001')
            -> 'close' -> 'hand_ins_left',
          '[]'::jsonb, 'which the document gives back as an empty list');

select lives_ok($$select app.pos_push_write_shift('f1474000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f1474000-0000-7000-8000-00000000c002', null))$$,
                'a close from before v0.92.0 is written');
select is(app.pos_shift_document('f1474000-0000-7000-8000-000000000000', 'f1474000-0000-7000-8000-00000000c002')
            -> 'close' -> 'hand_ins_left',
          '[]'::jsonb, 'and reads as leaving nothing');

select is(pg_temp.attempt($$update public.pos_shift set close_hand_ins_left = '{}'
                            where id = 'f1474000-0000-7000-8000-00000000c002'$$),
          'ERR 23514', 'what is left is a list');
select throws_ok($$insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by,
                     opening_float, client_updated_at, change_seq, close_hand_ins_left)
                   values (gen_random_uuid(), 'f1474000-0000-7000-8000-000000000000', 'f1474000-0000-7000-8000-0000000000a1',
                     gen_random_uuid(), '2026-12-03', now(), gen_random_uuid(), 0, now(), 1, '[]')$$,
                 '23514', null, 'an open shift leaves nothing');
select is(app.is_sync_flags(array['table_cash_cleared']), true, 'the flag table_cash_cleared is one the database takes');

select * from finish();
rollback;
