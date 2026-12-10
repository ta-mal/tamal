-- #383. Layer: integrity. pos_shift.close_received_at is the database's clock when the shift's close
-- was first stored (supabase/migrations/20261210200000_pos_shift_close_received.sql): set by the
-- stamp_close trigger on the insert of a closed shift or the update that closes it, never by a
-- writer, and kept when an earlier close replaces the kept one. A shift report compares it with the
-- created_at of payments, order events and shifts to list the sales that moved after the count.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set S1 '''5a1f7000-0000-7000-8000-000000000001'''
\set S2 '''5a1f7000-0000-7000-8000-000000000002'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');

-- runs a statement as postgres (the backend's view of constraints and triggers) and reports how it ended
create function pg_temp.attempt(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return 'OK';
exception when others then
  return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $$;

insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq, close_received_at)
  values (:S1, :TA, :A1, gen_random_uuid(), '2026-12-01', now(), gen_random_uuid(), 50000, now(), 1, '2000-01-01T00:00:00Z');
select is((select close_received_at from public.pos_shift where id = :S1), null::timestamptz, 'an open shift has no close receipt, whatever the writer sent');
select is(pg_temp.attempt($$update public.pos_shift set close_received_at = now() where id = '5a1f7000-0000-7000-8000-000000000001'$$),
  'ERR 42501 pos_shift.close_received_at cannot change once written', 'no writer sets it');

update public.pos_shift set status = 'closed', closed_at = '2026-12-01T23:00:00Z', closed_by = gen_random_uuid(),
  counted_cash = 50000, device_expected_cash = 50000 where id = :S1;
select is((select close_received_at from public.pos_shift where id = :S1), now(), 'the update that closes it stamps the database''s clock');

-- as if the close had been stored by an earlier push (one test transaction has one clock)
alter table public.pos_shift disable trigger user;
update public.pos_shift set close_received_at = '2026-12-01T23:05:00Z' where id = :S1;
alter table public.pos_shift enable trigger user;
select lives_ok($$update public.pos_shift set closed_at = '2026-12-01T22:45:00Z', closed_by = gen_random_uuid(), counted_cash = 50000, device_expected_cash = 50000 where id = '5a1f7000-0000-7000-8000-000000000001'$$,
  'an earlier close replaces the kept one');
select is((select close_received_at from public.pos_shift where id = :S1), '2026-12-01T23:05:00Z'::timestamptz, 'and keeps when the first close was stored');
select is(pg_temp.attempt($$update public.pos_shift set close_received_at = '2001-01-01T00:00:00Z' where id = '5a1f7000-0000-7000-8000-000000000001'$$),
  'ERR 42501 pos_shift.close_received_at cannot change once written', 'nor can a writer move it once set');

insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq,
    status, closed_at, closed_by, counted_cash, device_expected_cash, close_received_at)
  values (:S2, :TA, :A1, gen_random_uuid(), '2026-12-01', now(), gen_random_uuid(), 50000, now(), 2,
    'closed', '2026-12-01T23:00:00Z', gen_random_uuid(), 50000, 50000, '2000-01-01T00:00:00Z');
select is((select close_received_at from public.pos_shift where id = :S2), now(), 'a shift stored already closed is stamped on its insert, not with what the writer sent');

select is((select string_agg(t.tgname::text, ',' order by t.tgname::text collate "C") from pg_trigger t
           where t.tgrelid = 'public.pos_shift'::regclass and not t.tgisinternal and (t.tgtype & 2) = 2),
          'guard_fact_update,stamp_close,took_part,touch_row,touch_sync', 'stamp_close runs after the guard and before the sync number');

select * from finish();
rollback;
