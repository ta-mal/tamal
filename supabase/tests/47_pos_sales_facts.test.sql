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
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f5000000-0000-7000-8000-0000000000d1', 'f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('sales d1'::bytea), 'hex'), 'f5000000-0000-7000-8000-00000000000e');

-- Who may run what: the backend runs only app.pos_project_order; a session runs none.
select ok(not exists (
  select 1 from pg_proc p
  where p.pronamespace = 'app'::regnamespace
    and p.proname in ('pos_sales_fact_id', 'pos_sales_batch', 'pos_sales_lines', 'pos_project_order')
    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  'no session runs a sales-facts function');
select ok(has_function_privilege('service_role', 'app.pos_project_order(uuid, uuid, jsonb)', 'execute'),
          'the backend projects an order');
select ok(not has_function_privilege('service_role', 'app.pos_sales_batch(uuid, uuid, date)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_sales_lines(uuid, jsonb)', 'execute'),
          'the backend reaches the batch and the lines only through app.pos_project_order');
select ok((select prosecdef from pg_proc where oid = 'app.pos_project_order(uuid, uuid, jsonb)'::regprocedure),
          'app.pos_project_order is SECURITY DEFINER');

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
