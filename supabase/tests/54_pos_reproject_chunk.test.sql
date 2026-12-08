-- TM-373. Layer: the hourly re-project lists a chunk of orders in one call and locks once
-- (supabase/migrations/20261209180000_pos_reproject_chunk.sql).
-- Here: who may run the new functions, that a transaction takes a location's sync lock once however
-- many orders it lists and re-projects, and that an id that is no order of the tenant is left out.
-- What the job does with it is Python's (apps/api/tests/pos/test_reproject_job_polish_db.py).
begin;
select * from no_plan();

-- Who may run what.
select ok(not exists (
  select 1 from pg_proc p
  where p.pronamespace = 'app'::regnamespace and p.proname in ('pos_lock_sync_once', 'pos_sales_orders_of')
    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  'no session runs the chunk functions');
select ok(has_function_privilege('service_role', 'app.pos_sales_orders_of(uuid, uuid[])', 'execute')
          and not has_function_privilege('service_role', 'app.pos_lock_sync_once(uuid, uuid)', 'execute'),
          'the backend lists a chunk; the once-only lock is reached only through the entry points');
select ok((select bool_and(prosecdef) from pg_proc where oid in (
             'app.pos_lock_sync_once(uuid, uuid)'::regprocedure, 'app.pos_sales_orders_of(uuid, uuid[])'::regprocedure)),
          'the chunk functions are SECURITY DEFINER');

-- The lock is taken once a transaction: the location's counter row is not written again. Since
-- #375 (20261209200000_pos_cutover_batches.sql) it is a row lock (SELECT ... FOR UPDATE), so no
-- call writes a row version; that the first call does lock, so a push waits, takes two connections:
-- apps/api/tests/pos/test_reproject_job_chunks_db.py, "the first call of a chunk takes the sync lock".
create temp table seen (step text, at text);
create temp table pick as
  select o.tenant_id, o.location_id, array_agg(o.id order by o.id) as ids
  from (select * from public.pos_order order by id limit 5) o group by 1, 2 limit 1;
select ok((select cardinality(ids) >= 2 from pick), 'the seed has orders to list');

select app.pos_lock_sync_once(tenant_id, location_id) from pick;
insert into seen select 'first', c.ctid::text from public.sync_counter c, pick p
  where c.tenant_id = p.tenant_id and c.location_id = p.location_id;
select app.pos_lock_sync_once(tenant_id, location_id) from pick;
select count(*) from app.pos_sales_orders_of((select tenant_id from pick), (select ids from pick));
select count(*) from app.pos_sales_orders((select tenant_id from pick), null, (select location_id from pick), null, null);
insert into seen select 'after', c.ctid::text from public.sync_counter c, pick p
  where c.tenant_id = p.tenant_id and c.location_id = p.location_id;
select is((select at from seen where step = 'after'), (select at from seen where step = 'first'),
          'asked again, listing a chunk and a location take no second lock');

-- A first call in a transaction still locks (nothing was noted for another location).
select ok((select count(*) from app.pos_sales_orders_of((select tenant_id from pick), (select ids from pick))) = (select cardinality(ids) from pick),
          'the chunk lists exactly the orders asked for');
select is((select count(*) from app.pos_sales_orders_of((select tenant_id from pick), array[gen_random_uuid()])), 0::bigint,
          'an id that is no order of the tenant is left out');
select ok((select bool_and(o.business_date >= lag) from (
             select b.business_date, coalesce(lag(b.business_date) over (order by ord), b.business_date) as lag from (
               select po.business_date, row_number() over () as ord
               from app.pos_sales_orders_of((select tenant_id from pick), (select ids from pick)) x
               join public.pos_order po on po.id = x.id) b) o),
          'orders come in the order of a re-project of their days');

select * from finish();
rollback;
