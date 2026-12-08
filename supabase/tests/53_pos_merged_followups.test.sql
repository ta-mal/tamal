-- TM-339. Layer: integrity. pos_order.ended_seq and merged_seq are the location's change_seq of the
-- write that first stored the order's present end and its merge (20261208220000_pos_merge_order.sql),
-- set only by the trigger touch_sync_steps: what a writer sends in them is ignored. Rows are written
-- as postgres, as in 41. TM-338 (access): who may acknowledge a merged_away reconcile row.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set O1 '''0e0e0e0e-0000-7000-8000-000000000001'''
\set O2 '''0e0e0e0e-0000-7000-8000-000000000002'''
\set O3 '''0e0e0e0e-0000-7000-8000-000000000003'''
\set U1 '''11111111-1111-4111-8111-111111111111'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');

insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, change_seq, ended_seq, merged_seq)
values (:O1, :TA, :A1, '2027-01-01', 'A-1', 'dine_in', now(), :U1, :U1, :U1, now(), 0, 999, 999),
       (:O2, :TA, :A1, '2027-01-01', 'A-2', 'dine_in', now(), :U1, :U1, :U1, now(), 0, null, null);

select is((select (ended_seq, merged_seq)::text from public.pos_order where id = :O1), '(,)',
          'an open order that was not merged has neither number, whatever the writer sent');

-- the order is ended in one write, merged in a later one
update public.pos_order set status = 'closed', closed_at = now() where id = :O1;
select is((select ended_seq from public.pos_order where id = :O1), (select change_seq from public.pos_order where id = :O1),
          'the write that closes an order gives ended_seq its change_seq');
update public.pos_order set merged_into_order_id = :O2, ended_seq = 1 where id = :O1;
select ok((select ended_seq < merged_seq and merged_seq = change_seq from public.pos_order where id = :O1),
          'a merge in a later write gets a later merged_seq; the end keeps its number');
update public.pos_order set note = 'x', ended_seq = null, merged_seq = null where id = :O1;
select ok((select ended_seq < merged_seq and merged_seq < change_seq from public.pos_order where id = :O1),
          'a later write moves neither number, whatever it sends');

-- the end and the merge in one write: the same number
update public.pos_order set status = 'cancelled', cancelled_at = now(), merged_into_order_id = :O1 where id = :O2;
select ok((select ended_seq = merged_seq and merged_seq = change_seq from public.pos_order where id = :O2),
          'an end and a merge stored by one write share its change_seq');

-- a reopening clears the end; the next close is a new one
update public.pos_order set status = 'open', reopen_count = 1, closed_at = null where id = :O1;
select is((select ended_seq from public.pos_order where id = :O1), null::bigint, 'a reopened order has no end');
update public.pos_order set status = 'closed', closed_at = now() where id = :O1;
select ok((select ended_seq > merged_seq from public.pos_order where id = :O1),
          'closed again after the merge: its end is the later write');

-- inserted already merged and ended (one push brought it whole)
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, closed_at,
                              merged_into_order_id, opened_at, opened_by, assigned_to, device_id,
                              client_updated_at, change_seq)
values (:O3, :TA, :A1, '2027-01-01', 'A-3', 'dine_in', 'closed', now(), :O2, now(), :U1, :U1, :U1, now(), 0);
select ok((select ended_seq = merged_seq and merged_seq = change_seq from public.pos_order where id = :O3),
          'an order first stored merged and ended has both numbers from that write');

select ok(not has_function_privilege('service_role', 'app.pos_order_steps()', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_order_steps()', 'execute'),
          'nobody but the owner runs the trigger function');

-- TM-338: only the backend acknowledges a merged_away row
select ok(has_function_privilege('service_role', 'app.pos_sales_acknowledge_gap(uuid, uuid, bigint, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_sales_acknowledge_gap(uuid, uuid, bigint, uuid)', 'execute')
          and not has_function_privilege('anon', 'app.pos_sales_acknowledge_gap(uuid, uuid, bigint, uuid)', 'execute'),
          'only service_role may acknowledge a reconcile row');
select ok((select prosecdef from pg_proc where oid = 'app.pos_sales_acknowledge_gap(uuid, uuid, bigint, uuid)'::regprocedure),
          'it runs as its owner, so the backend needs no write grant on pos_sales_gap');

select * from finish();
rollback;
