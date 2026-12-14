-- #718. Layer: push apply. A close says the opening float its expected cash was summed from
-- (supabase/migrations/20261216150000_pos_shift_close_float.sql, contract v0.43 ShiftClose.opening_float):
-- the push stores it with the close, the document gives it back, it changes only with the close, a
-- close from before v0.43 reads as null, and an open shift has none.
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f7180000-0000-7000-8000-000000000000', 'Corte');
insert into public.location (tenant_id, id, name, timezone) values
  ('f7180000-0000-7000-8000-000000000000', 'f7180000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f7180000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f7180000-0000-7000-8000-0000000000d1', 'f7180000-0000-7000-8000-000000000000', 'f7180000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d718'::bytea), 'hex'), 'f7180000-0000-7000-8000-00000000000e');

-- A closed shift as the merge returns it; `summed_from` null leaves the key out (a close from before v0.43).
create function pg_temp.closed(id text, summed_from bigint) returns jsonb language sql as $$
  select jsonb_build_object(
    'id', id, 'location_id', 'f7180000-0000-7000-8000-0000000000a1',
    'device_id', 'f7180000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-03',
    'opened_at', '2026-12-03T14:00:00-06:00', 'opened_by', 'f7180000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'closed', 'updated_at', '2026-12-03T22:00:00-06:00',
    'flags', '[]'::jsonb,
    'close', jsonb_strip_nulls(jsonb_build_object(
      'at', '2026-12-03T22:00:00-06:00', 'by', 'f7180000-0000-7000-8000-0000000000b1',
      'counted', jsonb_build_array(jsonb_build_object('denomination', 100000, 'count', 1)),
      'counted_cash', 100000, 'expected_cash', 144000, 'difference', -44000,
      'opening_float', summed_from))) $$;
create function pg_temp.attempt(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return 'OK';
exception when others then
  return 'ERR ' || sqlstate;
end $$;

select lives_ok($$select app.pos_push_write_shift('f7180000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f7180000-0000-7000-8000-00000000c001', 140000))$$,
                'a close with the float it was summed from is written');
select is((select close_opening_float from public.pos_shift where id = 'f7180000-0000-7000-8000-00000000c001'),
          140000::bigint, 'and stored with the close');
select is(app.pos_shift_document('f7180000-0000-7000-8000-000000000000', 'f7180000-0000-7000-8000-00000000c001')
            -> 'close' -> 'opening_float',
          '140000'::jsonb, 'the document gives it back in the close');

select throws_ok($$update public.pos_shift set closed_at = '2026-12-03T23:00:00-06:00', close_opening_float = 150000
                   where id = 'f7180000-0000-7000-8000-00000000c001'$$,
                 '42501', 'pos_shift.close_opening_float is kept: only an earlier one replaces it, and it is never cleared',
                 'a later close brings no other float: the earliest close stands with its own (the message names the float)');
select lives_ok($$update public.pos_shift set closed_at = '2026-12-03T21:00:00-06:00', close_opening_float = 150000
                  where id = 'f7180000-0000-7000-8000-00000000c001'$$,
                'it changes with an earlier close that replaces the kept one');
select lives_ok($$update public.pos_shift set close_opening_float = 160000
                  where id = 'f7180000-0000-7000-8000-00000000c001'$$,
                'and with a close at the same instant (every close column changes at an equal instant)');
select lives_ok($$select app.pos_push_write_shift('f7180000-0000-7000-8000-0000000000d1',
                  jsonb_set(pg_temp.closed('f7180000-0000-7000-8000-00000000c001', 120000), '{close,at}',
                            '"2026-12-03T20:00:00-06:00"'))$$,
                'an earlier close with another float is pushed through the write');
select is((select close_opening_float from public.pos_shift where id = 'f7180000-0000-7000-8000-00000000c001'),
          120000::bigint, 'and it replaces the kept one with its float');

select lives_ok($$select app.pos_push_write_shift('f7180000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f7180000-0000-7000-8000-00000000c002', null))$$,
                'a close from before v0.43 is written');
select is(app.pos_shift_document('f7180000-0000-7000-8000-000000000000', 'f7180000-0000-7000-8000-00000000c002')
            -> 'close' -> 'opening_float',
          'null'::jsonb, 'and reads with no float');

select is(pg_temp.attempt($$update public.pos_shift set status = 'open', closed_at = null, closed_by = null, counted = null,
                              counted_cash = null, device_expected_cash = null, close_opening_float = null
                            where id = 'f7180000-0000-7000-8000-00000000c002'$$),
          'ERR 42501', 'a close is never taken away');
select is(pg_temp.attempt($$update public.pos_shift set close_opening_float = -1
                            where id = 'f7180000-0000-7000-8000-00000000c001'$$),
          'ERR 23514', 'a negative float is refused');
select throws_ok($$insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by,
                     opening_float, client_updated_at, change_seq, close_opening_float)
                   values (gen_random_uuid(), 'f7180000-0000-7000-8000-000000000000', 'f7180000-0000-7000-8000-0000000000a1',
                     gen_random_uuid(), '2026-12-03', now(), gen_random_uuid(), 0, now(), 1, 0)$$,
                 '23514', 'new row for relation "pos_shift" violates check constraint "pos_shift_close_opening_float"',
                 'an open shift has no close float (the check is named)');
select throws_ok($$insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by,
                     opening_float, client_updated_at, change_seq, status, closed_at, closed_by, counted_cash,
                     device_expected_cash, close_opening_float)
                   values (gen_random_uuid(), 'f7180000-0000-7000-8000-000000000000', 'f7180000-0000-7000-8000-0000000000a1',
                     gen_random_uuid(), '2026-12-03', now(), gen_random_uuid(), 0, now(), 1, 'closed', now(),
                     gen_random_uuid(), 0, 0, -1)$$,
                 '23514', 'new row for relation "pos_shift" violates check constraint "pos_shift_close_opening_float"',
                 'nor a closed one a negative one');

select * from finish();
rollback;
