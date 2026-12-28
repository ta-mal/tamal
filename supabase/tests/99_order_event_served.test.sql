-- #1543: `served` is a value of app.order_event_kind (migrations/20261226000000_order_event_served.sql), placed right after `kitchen_ready`. Rolled back.
begin;
select * from no_plan();

select ok(
  exists (
    select 1
    from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind' and e.enumlabel = 'served'
  ),
  'app.order_event_kind has served'
);

select is(
  (select array_agg(e.enumlabel::text order by e.enumsortorder)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind'
      and e.enumsortorder >= (select e2.enumsortorder from pg_enum e2 where e2.enumtypid = t.oid and e2.enumlabel = 'kitchen_ready')),
  array['kitchen_ready', 'served', 'allergy_checked', 'event_vouched', 'line_remade',
        'kitchen_recalled', 'dish_refunded', 'kitchen_fired', 'change_corrected', 'table_allergy',
        'kitchen_closed_allowed'],
  'it sits right after kitchen_ready'
);

select * from finish();
rollback;
