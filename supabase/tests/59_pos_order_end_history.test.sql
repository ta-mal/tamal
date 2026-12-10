-- #476. Layer: integrity. pos_order.end_history keeps an order's status, closed_at and cancelled_at
-- each time a write changed them once it has an end receipt, with the database's clock
-- (supabase/migrations/20261211200000_pos_order_end_history.sql): written by the stamp_end trigger,
-- never by a writer, at most 32 entries (a 33rd change empties it for good). A shift report rebuilds
-- an order at the count from the last entry, in array order, stored by then.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000476'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000476'''
\set O1 '''0e000000-0000-7000-8000-000000000476'''
\set O2 '''0e000000-0000-7000-8000-000000000477'''
\set O3 '''0e000000-0000-7000-8000-000000000478'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');

insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, end_history)
values (:O1, :TA, :A1, '2026-12-01', 'E-1', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
        now(), '[{"received": "2000-01-01T00:00:00Z"}]');
select is((select end_history from public.pos_order where id = :O1), '[]'::jsonb,
  'an open order has no end history, whatever the writer sent');

update public.pos_order set status = 'closed', closed_at = '2026-12-01T22:00:00Z' where id = :O1;
select is((select end_history from public.pos_order where id = :O1),
  jsonb_build_array(jsonb_build_object('received', now(), 'status', 'closed',
                                       'closed_at', '2026-12-01T22:00:00Z'::timestamptz, 'cancelled_at', null)),
  'the update that closes it keeps its columns with the database''s clock');

update public.pos_order set closed_at = '2026-12-01T21:50:00Z', end_history = '[]' where id = :O1;
select is((select jsonb_agg(e ->> 'closed_at') from jsonb_array_elements(
             (select end_history from public.pos_order where id = :O1)) e),
  jsonb_build_array(to_jsonb('2026-12-01T22:00:00Z'::timestamptz) #>> '{}',
                    to_jsonb('2026-12-01T21:50:00Z'::timestamptz) #>> '{}'),
  'an earlier closed_at is added after the first, and a writer cannot clear the history');

update public.pos_order set client_updated_at = client_updated_at + interval '1 minute' where id = :O1;
select is((select jsonb_array_length(end_history) from public.pos_order where id = :O1), 2,
  'a write that changes no end column adds nothing');

update public.pos_order set status = 'open', reopen_count = 1, closed_at = null where id = :O1;
select is((select end_history -> -1 ->> 'status' from public.pos_order where id = :O1), 'open',
  'a reopen is kept too: the order had no end in its columns from then');

insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, status, cancelled_at)
values (:O2, :TA, :A1, '2026-12-01', 'E-2', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
        now(), 'cancelled', '2026-12-01T21:00:00Z');
select is((select end_history -> 0 ->> 'status' from public.pos_order where id = :O2), 'cancelled',
  'an order stored already cancelled has its first entry from its insert');

-- 32 entries, then more changes: the history is emptied for good, so the order reads as it is now
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, status, closed_at)
values (:O3, :TA, :A1, '2026-12-01', 'E-3', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
        now(), 'closed', '2026-12-01T22:00:00Z');
do $$
begin
  for i in 1..31 loop
    update public.pos_order set closed_at = '2026-12-01T22:00:00Z'::timestamptz - make_interval(mins => i)
    where id = '0e000000-0000-7000-8000-000000000478';
  end loop;
end
$$;
select is((select jsonb_array_length(end_history) from public.pos_order where id = :O3), 32,
  'the history holds 32 entries');
update public.pos_order set closed_at = '2026-12-01T21:00:00Z' where id = :O3;
select is((select end_history from public.pos_order where id = :O3), '[]'::jsonb,
  'a 33rd change empties it: no entry can be dropped for one a tablet chose');
update public.pos_order set closed_at = '2026-12-01T20:59:00Z' where id = :O3;
select is((select end_history from public.pos_order where id = :O3), '[]'::jsonb,
  'and it stays empty, so the order reads as it is now');

-- as if O2 had ended before #466 with no end event: no receipt, so no history while it stays ended
alter table public.pos_order disable trigger user;
update public.pos_order set end_received_at = null, end_history = '[]' where id = :O2;
alter table public.pos_order enable trigger user;
update public.pos_order set cancelled_at = '2026-12-01T20:00:00Z' where id = :O2;
select is((select end_history from public.pos_order where id = :O2), '[]'::jsonb,
  'an order with no end receipt gets no history, so it reads as before #466');

select is((select count(*) from pg_trigger t
           where t.tgrelid = 'public.pos_order'::regclass and not t.tgisinternal and t.tgenabled <> 'O'),
          0::bigint, 'every trigger of pos_order is on after the fill');

select * from finish();
rollback;
