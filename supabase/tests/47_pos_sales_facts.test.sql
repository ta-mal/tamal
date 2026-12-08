-- TM-291. Layer: sales facts of POS orders (supabase/migrations/20261208090000_pos_sales_facts.sql).
-- Here: who may run the functions, the stable ids, the one source and the one live batch per
-- location and day, and the refusal of an order that is not the device's location's. What an
-- order becomes, re-pushes, late facts and convergence are Python's
-- (apps/api/tests/pos/test_sales_facts.py, test_sales_facts_db.py).
begin;
select * from no_plan();

insert into public.tenant (id, name) values
  ('f5000000-0000-7000-8000-000000000000', 'Ventas'), ('f6000000-0000-7000-8000-000000000000', 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f5000000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by, paired_at) values
  ('f5000000-0000-7000-8000-0000000000d1', 'f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('sales d1'::bytea), 'hex'), 'f5000000-0000-7000-8000-00000000000e',
   '2026-12-01T03:00:00Z'),  -- 2026-11-30 21:00 in Mexico City: the location's first pairing
  ('f5000000-0000-7000-8000-0000000000d2', 'f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1',
   'Caja 2', 'ios', '1.0.0', 'B', encode(sha256('sales d2'::bytea), 'hex'), 'f5000000-0000-7000-8000-00000000000e',
   '2026-12-05T18:00:00Z');

-- Who may run what: the backend runs the five entry points; a session runs none.
select ok(not exists (
  select 1 from pg_proc p
  where p.pronamespace = 'app'::regnamespace
    and (p.proname like 'pos_sales%' or p.proname in ('pos_project_order', 'pos_reproject_order', 'pos_batch_stays_applied'))
    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  'no session runs a sales-facts function');
select ok(has_function_privilege('service_role', 'app.pos_project_order(uuid, uuid, jsonb)', 'execute')
          and has_function_privilege('service_role', 'app.pos_reproject_order(uuid, uuid, jsonb)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sales_refused(uuid, uuid, text)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sales_orders(uuid, uuid, uuid, date, date)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sales_gaps(uuid, uuid, date, date)', 'execute'),
          'the backend projects, re-projects, marks a refusal and reconciles');
select ok(not has_function_privilege('service_role', 'app.pos_sales_batch(uuid, uuid, date)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_sales_lines(uuid, jsonb)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_sales_project(uuid, uuid, uuid, jsonb)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_sales_gap_note(uuid, uuid, uuid, date, text, text)', 'execute'),
          'the backend reaches the batch, the lines, the writes and the gaps only through the entry points');
select ok((select bool_and(prosecdef) from pg_proc where oid in (
             'app.pos_project_order(uuid, uuid, jsonb)'::regprocedure, 'app.pos_reproject_order(uuid, uuid, jsonb)'::regprocedure,
             'app.pos_sales_refused(uuid, uuid, text)'::regprocedure,
             'app.pos_sales_orders(uuid, uuid, uuid, date, date)'::regprocedure,
             'app.pos_sales_gaps(uuid, uuid, date, date)'::regprocedure)),
          'the entry points are SECURITY DEFINER');
select ok(not has_table_privilege('authenticated', 'public.pos_sales_gap', 'select')
          and not has_table_privilege('anon', 'public.pos_sales_gap', 'select'),
          'no session reads the gaps');

-- The window: first pairing (in the location's time zone) minus 1 day, to business today plus 1.
set local app.today = '2026-12-10';
select results_eq(
  $$select first_day, last_day from app.pos_sales_window('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1')$$,
  $$values ('2026-11-29'::date, '2026-12-11'::date)$$,
  'the window runs from the first pairing minus 1 day to today plus 1 day');
select results_eq(
  $$select first_day, last_day from app.pos_sales_window('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a2')$$,
  $$values (null::date, '2026-12-11'::date)$$,
  'a location no device was paired at has no window');

-- What the readers sum is bounded per row, so no sum of a period overflows int8.
select throws_ok(
  $$update public.sale_ticket set total = 10000000001 where id = (select id from public.sale_ticket order by id limit 1)$$,
  '23514', null, 'a ticket above 100,000,000.00 pesos is refused');
select throws_ok(
  $$update public.sale_line set net = -10000000001 where id = (select id from public.sale_line order by id limit 1)$$,
  '23514', null, 'a line below -100,000,000.00 pesos is refused');
select ok((select convalidated and pg_get_constraintdef(oid) like '%amount >= ''-10000000000''::bigint%'
            from pg_constraint where conrelid = 'public.payment'::regclass and conname = 'payment_amounts_bounded'),
          'a payment above 100,000,000.00 pesos is refused (the seed has no payment to try it on)');
select throws_ok(
  $$update public.daily_sales_agg set net_sales = 10000000001 where id = (select id from public.daily_sales_agg order by id limit 1)$$,
  '23514', null, 'a day above 100,000,000.00 pesos is refused');
select throws_ok(
  $$update public.item_sales_agg set net = 10000000001 where id = (select id from public.item_sales_agg order by id limit 1)$$,
  '23514', null, 'an item row above 100,000,000.00 pesos is refused');

-- Stable ids, per tenant and per kind.
select is(app.pos_sales_fact_id('f5000000-0000-7000-8000-000000000000', 'order', 'f5000000-0000-7000-8000-00000000a001'),
          app.pos_sales_fact_id('f5000000-0000-7000-8000-000000000000', 'order', 'f5000000-0000-7000-8000-00000000a001'),
          'the same POS id gives the same fact id');
select isnt(app.pos_sales_fact_id('f5000000-0000-7000-8000-000000000000', 'order', 'f5000000-0000-7000-8000-00000000a001'),
            app.pos_sales_fact_id('f6000000-0000-7000-8000-000000000000', 'order', 'f5000000-0000-7000-8000-00000000a001'),
            'another tenant gets another id');
select isnt(app.pos_sales_fact_id('f5000000-0000-7000-8000-000000000000', 'order', 'f5000000-0000-7000-8000-00000000a001'),
            app.pos_sales_fact_id('f5000000-0000-7000-8000-000000000000', 'line', 'f5000000-0000-7000-8000-00000000a001'),
            'another kind gets another id');
select isnt(app.pos_sales_fact_id('f5000000-0000-7000-8000-000000000000', 'order', 'f5000000-0000-7000-8000-00000000a001'),
            'f5000000-0000-7000-8000-00000000a001'::uuid, 'a fact id is never the POS id');

-- One source per tenant, one live batch per location and business date.
create temporary table got as
  select 1 as n, * from app.pos_sales_batch('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1', '2026-12-03')
  union all
  select 2, * from app.pos_sales_batch('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1', '2026-12-03')
  union all
  select 3, * from app.pos_sales_batch('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a2', '2026-12-03')
  union all
  select 4, * from app.pos_sales_batch('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1', '2026-12-04');
select is((select count(distinct batch_id) from got), 3::bigint, 'one batch per location and day, made once');
select is((select count(distinct source_id) from got), 1::bigint, 'one POS source for the tenant');
select is((select count(*) from public.source where tenant_id = 'f5000000-0000-7000-8000-000000000000' and kind = 'mermia_pos'),
          1::bigint, 'the source is stored once');
select results_eq(
  $$select b.slice_key, b.status::text, b.quality::text, b.parser, b.location_id from public.import_batch b
    where b.id = (select batch_id from got where n = 1)$$,
  $$values ('mermia_pos:f5000000-0000-7000-8000-0000000000a1:2026-12-03', 'applied', 'push', 'tamal_pos@v1',
            'f5000000-0000-7000-8000-0000000000a1'::uuid)$$,
  'the live batch is applied, a push, and names its slice');

-- An order that is not the device's location's is refused as a document.
select throws_ok(
  $$select app.pos_project_order('f5000000-0000-7000-8000-0000000000d1', 'f5000000-0000-7000-8000-00000000a0ff', null)$$,
  '42501', null, 'an order the location does not hold has no facts to write');

select * from finish();
rollback;
