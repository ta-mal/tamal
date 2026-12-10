-- #473. Layer: data (supabase/migrations/20261211160000_tax_default_history.sql).
-- A change of a tenant's default tax rate is kept once, for that tenant only; no client reads or
-- writes the history. (The push's reading of each day's default: apps/api/tests/pos/
-- test_tax_default_history_db.py.)
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000473'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000473'''
\set LA '''a1a1a1a1-0000-7000-8000-000000000473'''
\set LB '''b1b1b1b1-0000-7000-8000-000000000473'''

insert into public.tenant (id, name, settings) values
  (:TA, 'Taquería A', '{"default_tax_rate": "0.16"}'), (:TB, 'Taquería B', '{"default_tax_rate": "0.16"}');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :LA, 'Centro', 'America/Mexico_City'), (:TB, :LB, 'Norte', 'America/Mexico_City');

update public.tenant set settings = settings || '{"default_tax_rate": "0.08"}' where id = :TA;
select results_eq(
  $$select tenant_id, rate_before, rate_after from public.tenant_tax_rate_change
    where tenant_id in ('aaaaaaaa-0000-7000-8000-000000000473', 'bbbbbbbb-0000-7000-8000-000000000473')$$,
  $$values ('aaaaaaaa-0000-7000-8000-000000000473'::uuid, 0.16::numeric, 0.08::numeric)$$,
  'one row, for the tenant whose rate changed only');
update public.tenant set settings = settings || '{"default_tax_rate": "0.080"}' where id = :TA;
update public.tenant set name = 'Taquería A, S.A.' where id = :TA;
select is((select count(*) from public.tenant_tax_rate_change
           where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000473'), 1::bigint,
          'the same rate written again, or another change of the tenant, writes nothing');

select ok(not has_table_privilege('authenticated', 'public.tenant_tax_rate_change', 'select'),
          'an account never reads the history');
select ok(not has_table_privilege('authenticated', 'public.tenant_tax_rate_change', 'insert'),
          'nor forges a past change');
select ok(not has_function_privilege('authenticated', 'app.record_tax_default_change()', 'execute'),
          'nor runs the trigger''s function');

select * from finish();
rollback;
