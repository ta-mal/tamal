-- TM-291. Layer: sales facts of POS orders (supabase/migrations/20261208200000_pos_sales_facts.sql).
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
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by, paired_at, created_at) values
  ('f5000000-0000-7000-8000-0000000000d1', 'f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('sales d1'::bytea), 'hex'), 'f5000000-0000-7000-8000-00000000000e',
   '2026-12-01T03:00:00Z', '2026-12-01T03:00:00Z'),  -- 2026-11-30 21:00 in Mexico City: the location's first device
  ('f5000000-0000-7000-8000-0000000000d2', 'f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1',
   'Caja 2', 'ios', '1.0.0', 'B', encode(sha256('sales d2'::bytea), 'hex'), 'f5000000-0000-7000-8000-00000000000e',
   '2026-12-05T18:00:00Z', '2026-12-05T18:00:00Z');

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

-- The window: the day the first device was created (in the location's time zone) minus 1 day, to
-- business today plus 1.
set local app.today = '2026-12-10';
select results_eq(
  $$select first_day, last_day from app.pos_sales_window('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1')$$,
  $$values ('2026-11-29'::date, '2026-12-11'::date)$$,
  'the window runs from the first device minus 1 day to today plus 1 day');
-- A re-pair (app.pair_device sets paired_at to now()) does not move it: created_at never moves.
update public.pos_device set paired_at = '2026-12-09T18:00:00Z'
where id in ('f5000000-0000-7000-8000-0000000000d1', 'f5000000-0000-7000-8000-0000000000d2');
select results_eq(
  $$select first_day, last_day from app.pos_sales_window('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1')$$,
  $$values ('2026-11-29'::date, '2026-12-11'::date)$$,
  'a re-pair of every device of the location does not move the window');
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

-- Round 3 (ERMO, 2026-12-07): holds a manager clears, and the cut-over date per location. -------
select ok(has_function_privilege('service_role', 'app.pos_sales_clear_hold(uuid, uuid, bigint, uuid)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sales_set_cutover(uuid, uuid, date, uuid, integer)', 'execute'),
          'the backend clears a hold and sets a cut-over date for a person');
select ok((select bool_and(prosecdef and proconfig @> array['search_path=""']) from pg_proc where oid in (
             'app.pos_sales_clear_hold(uuid, uuid, bigint, uuid)'::regprocedure,
             'app.pos_sales_set_cutover(uuid, uuid, date, uuid, integer)'::regprocedure,
             'app.pos_sales_sr_guard()'::regprocedure)),
          'both, and the SR guard that takes the sync lock, are SECURITY DEFINER with an empty search_path');
select ok(not has_function_privilege('service_role', 'app.pos_sales_approver(uuid, uuid, uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_sales_hold(uuid, uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_sales_sr_from(uuid, uuid, date)', 'execute'),
          'who may approve, what holds an order and where SR data lies are reached only through the entry points');
select ok(not has_table_privilege('authenticated', 'public.pos_sales_cutover', 'select')
          and not has_table_privilege('authenticated', 'public.pos_sales_hold_clear', 'select')
          and not has_table_privilege('authenticated', 'public.pos_sales_cutover', 'update')
          and not has_table_privilege('anon', 'public.pos_sales_cutover', 'select'),
          'no session reads or writes a cut-over date or a cleared hold: only the definers do');

-- Only an owner, admin or manager of the location approves; support and the POS roles never do.
insert into public.app_user (id, name) values
  ('f5000000-0000-7000-8000-0000000000e1', 'Soporte'), ('f5000000-0000-7000-8000-0000000000e2', 'Cajero'),
  ('f5000000-0000-7000-8000-0000000000e3', 'Admin'), ('f5000000-0000-7000-8000-0000000000e4', 'Gerente Dos');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations, can_approve) values
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000e1', 'support', null, true, '{}'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000e2', 'cashier',
   array['f5000000-0000-7000-8000-0000000000a1']::uuid[], false, '{}'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000e3', 'admin', null, true, '{}'),
  ('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000e4', 'manager',
   array['f5000000-0000-7000-8000-0000000000a2']::uuid[], false, '{}');
select results_eq(
  $$select u, app.pos_sales_set_cutover('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1',
                                        '2026-12-01', u, 2000) ->> 'code'
    from unnest(array['f5000000-0000-7000-8000-0000000000e1', 'f5000000-0000-7000-8000-0000000000e2',
                      'f5000000-0000-7000-8000-0000000000e4', 'f5000000-0000-7000-8000-0000000000ee']::uuid[]) with ordinality x(u, n)
    order by n$$,
  $$values ('f5000000-0000-7000-8000-0000000000e1'::uuid, 'forbidden'), ('f5000000-0000-7000-8000-0000000000e2', 'forbidden'),
           ('f5000000-0000-7000-8000-0000000000e4', 'forbidden'), ('f5000000-0000-7000-8000-0000000000ee', 'not_found')$$,
  'support, a cashier and another location''s manager are refused; a stranger is not found');
select is((select count(*) from public.pos_sales_cutover where tenant_id = 'f5000000-0000-7000-8000-000000000000'),
          0::bigint, 'no refused call sets a date');
select is((select string_agg(after ->> 'reason', ',' order by ts, id) from public.audit_log
           where tenant_id = 'f5000000-0000-7000-8000-000000000000' and action = 'pos_sales.cutover_refused'),
          'role,role,location', 'each refusal of a member is audit-logged with why');
select is(app.pos_sales_set_cutover('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-0000000000a1',
                                    '2026-12-01', 'f5000000-0000-7000-8000-0000000000e3', 2000) ->> 'code',
          'set', 'an admin sets it');
select results_eq(
  $$select actor_user_id, actor_kind::text, before ->> 'cutover_date', after ->> 'cutover_date',
           after ->> 'tickets_removed', after ->> 'total_removed' from public.audit_log
    where tenant_id = 'f5000000-0000-7000-8000-000000000000' and action = 'pos_sales.cutover_set'$$,
  $$values ('f5000000-0000-7000-8000-0000000000e3'::uuid, 'user', null::text, '2026-12-01', '0', '0')$$,
  'the change is audit-logged with its person, the date before and after, and what it removed');
select is(app.pos_sales_clear_hold('f5000000-0000-7000-8000-000000000000', 'f5000000-0000-7000-8000-00000000a0ff',
                                   0, 'f5000000-0000-7000-8000-0000000000e3') ->> 'code',
          'not_found', 'no hold to clear on an order the tenant does not have');

-- An SR batch never applies on or after its location's cut-over date; a POS batch does.
insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)
select l.tenant_id, l.id, '2026-10-11' from public.location l where l.id = '705e8e51-376b-5785-adbb-405eff4e2a22';
insert into public.import_batch (id, tenant_id, source_id, location_id, parser, slice_key, status)
select 'f5000000-0000-7000-8000-00000000bb01', b.tenant_id, b.source_id, b.location_id, b.parser,
       replace(b.slice_key, '2026-10-11', '2026-10-30'), 'parsed'
from public.import_batch b
where b.location_id = '705e8e51-376b-5785-adbb-405eff4e2a22' and b.status = 'applied' and b.slice_key like '%:2026-10-11:2026-10-11'
order by b.id limit 1;
select throws_ok(
  $$update public.import_batch set status = 'applied', applied_at = now() where id = 'f5000000-0000-7000-8000-00000000bb01'$$,
  '55000', null, 'an SR batch on or after the cut-over date never applies');
select lives_ok(
  $$select app.pos_sales_batch(l.tenant_id, l.id, '2026-10-30') from public.location l where l.id = '705e8e51-376b-5785-adbb-405eff4e2a22'$$,
  'a POS batch on that day is made applied');

select * from finish();
rollback;
