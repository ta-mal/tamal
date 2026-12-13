-- TM-314. Layer: a move of a location's cut-over date leaves its days to re-count in
-- public.pos_sales_cutover_pending, and the backend re-counts them in chunks
-- (supabase/migrations/20261209200000_pos_cutover_batches.sql).
-- Here: who may run what, the cursor (list, advance, done), the reconcile's `cut-over pending`
-- rows and the dropped five-argument date change. The chunks, the SR guard, a push meanwhile and a
-- second move are Python's (apps/api/tests/pos/test_cutover_batches_db.py).
begin;
select * from no_plan();

-- Who may run what.
select ok(not exists (
  select 1 from pg_proc p
  where p.pronamespace = 'app'::regnamespace
    and p.proname in ('pos_sales_set_cutover', 'pos_sales_pending_orders', 'pos_sales_pending_advance',
                      'pos_sales_pending_locations')
    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  'no session moves a date or re-counts');
select ok(has_function_privilege('service_role', 'app.pos_sales_set_cutover(uuid, uuid, date, uuid)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sales_pending_orders(uuid, uuid, integer)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sales_pending_advance(uuid, uuid, date, uuid)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sales_pending_locations(uuid)', 'execute'),
          'the backend moves a date and re-counts it');
select ok((select bool_and(prosecdef and proconfig @> array['search_path=""']) from pg_proc where oid in (
             'app.pos_sales_set_cutover(uuid, uuid, date, uuid)'::regprocedure,
             'app.pos_sales_pending_orders(uuid, uuid, integer)'::regprocedure,
             'app.pos_sales_pending_advance(uuid, uuid, date, uuid)'::regprocedure,
             'app.pos_sales_pending_locations(uuid)'::regprocedure)),
          'all four are SECURITY DEFINER with an empty search_path');
select ok(not exists (select 1 from pg_proc where pronamespace = 'app'::regnamespace
                        and proname = 'pos_sales_set_cutover' and pronargs = 5),
          'the date change with an order cap is gone');
select ok(not has_table_privilege('authenticated', 'public.pos_sales_cutover_pending', 'select')
          and not has_table_privilege('anon', 'public.pos_sales_cutover_pending', 'select')
          and not has_table_privilege('authenticated', 'public.pos_sales_cutover_pending', 'insert'),
          'no session reads or writes what is left to re-count');

-- A seeded location with orders, all of its days pending.
create temp table pick as
  select o.tenant_id, o.location_id, min(o.business_date) as d0, max(o.business_date) as d1, count(*) as n
  from public.pos_order o group by 1, 2 having count(*) >= 2 order by count(*) desc, 2 limit 1;
select ok((select n >= 2 from pick), 'the seed has a location with orders');
insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
  select tenant_id, location_id, d0, d1 from pick;

select is((select count(*) from app.pos_sales_pending_orders((select tenant_id from pick), (select location_id from pick), 100000)),
          (select n from pick), 'every order of the pending days is listed');
select is((select count(*) from app.pos_sales_pending_orders((select tenant_id from pick), (select location_id from pick), 1)),
          1::bigint, 'a chunk lists at most its size');
select results_eq(
  $$select reason, count(*) from app.pos_sales_gaps((select tenant_id from pick), (select location_id from pick)) group by 1$$,
  $$select 'cut-over pending'::text, count(*) from public.pos_order o join pick k
      on k.tenant_id = o.tenant_id and k.location_id = o.location_id where o.status <> 'open'$$,
  'the reconcile lists every pending order that is not open, as cut-over pending, whatever it was');
select is(app.pos_sales_pending_locations((select tenant_id from pick)), (select location_id from pick),
          'the tenant''s pending location is listed for the hourly job');

-- A chunk re-counted the first one: the cursor moves past it.
create temp table firsts as
  select * from app.pos_sales_pending_orders((select tenant_id from pick), (select location_id from pick), 1);
select is(app.pos_sales_pending_advance((select tenant_id from pick), (select location_id from pick),
            (select business_date from firsts order by business_date desc, id desc limit 1),
            (select id from firsts order by business_date desc, id desc limit 1)),
          'more', 'orders are left after the cursor');
select is((select count(*) from app.pos_sales_pending_orders((select tenant_id from pick), (select location_id from pick), 100000)),
          (select n - 1 from pick), 'the next chunk starts after the cursor');
select is((select count(*) from app.pos_sales_gaps((select tenant_id from pick), (select location_id from pick)) g
           join firsts f on f.id = g.order_id where g.reason = 'cut-over pending'),
          0::bigint, 'the orders re-counted are no longer pending');

-- The last chunk: the row goes, and the next call finds nothing.
create temp table last_one as
  select * from app.pos_sales_pending_orders((select tenant_id from pick), (select location_id from pick), 100000)
  order by business_date desc, id desc limit 1;
select is(app.pos_sales_pending_advance((select tenant_id from pick), (select location_id from pick),
            (select business_date from last_one), (select id from last_one)),
          'done', 'no order is left after the last one');
select is((select count(*) from public.pos_sales_cutover_pending p join pick k
           on k.tenant_id = p.tenant_id and k.location_id = p.location_id), 0::bigint, 'the pending row is gone');
select is(app.pos_sales_pending_advance((select tenant_id from pick), (select location_id from pick), null, null),
          'none', 'a location with nothing pending answers none');
select throws_ok(
  format('select app.pos_sales_pending_advance(%L, %L, %L, null)',
         (select tenant_id from pick), (select location_id from pick), (select d0 from pick)),
  '22023', null, 'a cursor needs both its date and its order');

-- A range with no order (a date set on a quiet day) is done at once.
insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
  select tenant_id, location_id, d1 + 100, d1 + 101 from pick;
select is(app.pos_sales_pending_advance((select tenant_id from pick), (select location_id from pick), null, null),
          'done', 'nothing to re-count: done, and the row goes');

-- #375: the once-a-transaction lock writes no row version, first call included.
create temp table seen as
  select c.ctid::text as at from public.sync_counter c join pick k
  on k.tenant_id = c.tenant_id and k.location_id = c.location_id;
select is((select count(*) from app.pos_sales_orders_of((select tenant_id from pick), array(select id from firsts))),
          1::bigint, 'a chunk lists its orders under the lock');
select is((select c.ctid::text from public.sync_counter c join pick k
           on k.tenant_id = c.tenant_id and k.location_id = c.location_id),
          (select at from seen), 'the row lock leaves the counter row as it was');

select * from finish();
rollback;
