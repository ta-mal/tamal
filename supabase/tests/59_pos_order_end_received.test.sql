-- #466. Layer: integrity. pos_order.end_received_at is the database's clock when an order's closed_at
-- or cancelled_at was first stored (supabase/migrations/20261211140000_pos_order_end_received.sql):
-- set by the stamp_end trigger on the insert of an ended order or the update that ends it, never by
-- a writer, and kept after that (null kept too, for an order ended before the migration, while it
-- stays ended). A shift report compares it with the shift's close_received_at to
-- know whether an order ended only by those columns was ended at the count.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000466'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000466'''
\set O1 '''0e000000-0000-7000-8000-000000000466'''
\set O2 '''0e000000-0000-7000-8000-000000000467'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');

insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, end_received_at)
values (:O1, :TA, :A1, '2026-12-01', 'E-1', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
        now(), '2000-01-01T00:00:00Z');
select is((select end_received_at from public.pos_order where id = :O1), null::timestamptz,
  'an open order has no end receipt, whatever the writer sent');

update public.pos_order set status = 'closed', closed_at = '2026-12-01T22:00:00Z' where id = :O1;
select is((select end_received_at from public.pos_order where id = :O1), now(),
  'the update that closes it stamps the database''s clock');

-- as if the end had been stored by an earlier push (one test transaction has one clock)
alter table public.pos_order disable trigger user;
update public.pos_order set end_received_at = '2026-12-01T22:05:00Z' where id = :O1;
alter table public.pos_order enable trigger user;
update public.pos_order set status = 'open', reopen_count = 1, closed_at = null where id = :O1;
select is((select end_received_at from public.pos_order where id = :O1), '2026-12-01T22:05:00Z'::timestamptz,
  'a reopen keeps when the first end was stored');
update public.pos_order set status = 'cancelled', cancelled_at = '2026-12-01T22:30:00Z',
  end_received_at = '2001-01-01T00:00:00Z' where id = :O1;
select is((select end_received_at from public.pos_order where id = :O1), '2026-12-01T22:05:00Z'::timestamptz,
  'a later end, or a writer, does not move it');

insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, status, cancelled_at, end_received_at)
values (:O2, :TA, :A1, '2026-12-01', 'E-2', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
        now(), 'cancelled', '2026-12-01T21:00:00Z', '2000-01-01T00:00:00Z');
select is((select end_received_at from public.pos_order where id = :O2), now(),
  'an order stored already cancelled is stamped on its insert, not with what the writer sent');

-- as if O2 had ended before the migration with no end event (the fill leaves it null)
alter table public.pos_order disable trigger user;
update public.pos_order set end_received_at = null where id = :O2;
alter table public.pos_order enable trigger user;
update public.pos_order set client_updated_at = client_updated_at + interval '1 minute' where id = :O2;
select is((select end_received_at from public.pos_order where id = :O2), null::timestamptz,
  'an order ended before the migration with no known receipt keeps none while its end stays, so it reads as before #466');
update public.pos_order set status = 'open', reopen_count = 1, cancelled_at = null where id = :O2;
update public.pos_order set status = 'closed', closed_at = '2026-12-01T23:00:00Z' where id = :O2;
select is((select end_received_at from public.pos_order where id = :O2), now(),
  'reopened and ended again, it is stamped: that end was first stored then');

select is((select count(*) from pg_trigger t
           where t.tgrelid = 'public.pos_order'::regclass and not t.tgisinternal and t.tgenabled <> 'O'),
          0::bigint, 'every trigger of pos_order is on after the fill');

select * from finish();
rollback;
