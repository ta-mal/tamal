-- #1679: "Devolver un platillo" (migrations/20261227020000_pos_dish_refunded.sql): `dish_refunded` is a
-- value of app.order_event_kind, right after kitchen_recalled (then #1649's kitchen_fired), where tamal_contracts.pos.OrderEventKind
-- has it. The push storing one is apps/api/tests/pos/test_dish_refund_db_1679.py. Rolled back.
begin;
select * from no_plan();

select ok(
  exists (
    select 1
    from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind' and e.enumlabel = 'dish_refunded'
  ),
  'app.order_event_kind has dish_refunded'
);

select is(
  (select array_agg(e.enumlabel::text order by e.enumsortorder)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind'
      and e.enumsortorder >= (select e2.enumsortorder from pg_enum e2 where e2.enumtypid = t.oid and e2.enumlabel = 'kitchen_recalled')
      -- up to kitchen_fired: values added after it (#1810's change_corrected, #1817's picked_up) are their own tests'
      and e.enumsortorder <= (select e3.enumsortorder from pg_enum e3 where e3.enumtypid = t.oid and e3.enumlabel = 'kitchen_fired')),
  array['kitchen_recalled', 'dish_refunded', 'kitchen_fired'],
  'dish_refunded sits right after kitchen_recalled (then #1649''s kitchen_fired)'
);

select * from finish();
rollback;
