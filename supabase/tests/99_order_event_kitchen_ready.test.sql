-- TM-1407: `kitchen_ready` is a value of app.order_event_kind (migrations/20261222190000_order_event_kitchen_ready.sql), placed right after `discount_removed`. Rolled back.
begin;
select * from no_plan();

select ok(
  exists (
    select 1
    from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind' and e.enumlabel = 'kitchen_ready'
  ),
  'app.order_event_kind has kitchen_ready'
);

select is(
  (select array_agg(e.enumlabel::text order by e.enumsortorder)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind'
      and e.enumsortorder >= (select e2.enumsortorder from pg_enum e2 where e2.enumtypid = t.oid and e2.enumlabel = 'discount_removed')
      -- up to kitchen_fired: values added after it (#1817's picked_up and later) are their own tests'
      and e.enumsortorder <= (select e3.enumsortorder from pg_enum e3 where e3.enumtypid = t.oid and e3.enumlabel = 'kitchen_fired')),
  array['discount_removed', 'kitchen_ready', 'served', 'allergy_checked', 'event_vouched', 'line_remade',
        'kitchen_recalled', 'dish_refunded', 'kitchen_fired'],
  'it sits right after discount_removed'
);

select * from finish();
rollback;
