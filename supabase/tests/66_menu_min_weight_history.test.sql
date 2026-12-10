-- #501. Layer: data (supabase/migrations/20261211200000_menu_min_weight_history.sql).
-- A change of an item's minimum weight is kept once, for that item only; no client reads or writes the
-- history. (The push's reading of each day's minimum: apps/api/tests/pos/test_menu_min_weight_history_db.py.)
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000501'''
\set LA '''a1a1a1a1-0000-7000-8000-000000000501'''
\set CAT '''c0000000-0000-7000-8000-000000000501'''
\set I1 '''17000000-0000-7000-8000-000000000501'''
\set I2 '''17010000-0000-7000-8000-000000000501'''

insert into public.tenant (id, name) values (:TA, 'Taquería del peso');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :LA, 'Centro', 'America/Mexico_City');
insert into public.menu_category (tenant_id, id, location_id, name) values (:TA, :CAT, null, 'Platos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind, sold_by_weight) values
  (:TA, :I1, null, 'Arrachera por kilo', :CAT, 'dish', true),
  (:TA, :I2, null, 'Pescado por kilo', :CAT, 'dish', true);

update public.menu_item set min_weight_kg = 0.1 where id = :I1;
update public.menu_item set min_weight_kg = 0.100 where id = :I1;
update public.menu_item set name = 'Arrachera' where id = :I1;
select results_eq(
  $$select menu_item_id, weight_before from public.menu_item_min_weight_change
    where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000501'$$,
  $$values ('17000000-0000-7000-8000-000000000501'::uuid, null::numeric)$$,
  'one row for the item whose minimum changed (from none); the same value again or another field writes nothing');

update public.menu_item set min_weight_kg = null where id = :I1;
select results_eq(
  $$select weight_before from public.menu_item_min_weight_change
    where menu_item_id = '17000000-0000-7000-8000-000000000501' order by changed_at, id$$,
  $$values (null::numeric), (0.1::numeric)$$,
  'clearing it is a change too, and keeps the value before');

select ok(not has_table_privilege('authenticated', 'public.menu_item_min_weight_change', 'select'),
          'an account never reads the history');
select ok(not has_table_privilege('authenticated', 'public.menu_item_min_weight_change', 'insert'),
          'nor forges a past change');
select ok(not has_function_privilege('authenticated', 'app.record_min_weight_change()', 'execute'),
          'nor runs the trigger''s function');

select * from finish();
rollback;
