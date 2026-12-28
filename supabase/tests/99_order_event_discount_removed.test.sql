-- TM-847 (#847): `discount_removed` is a value of app.order_event_kind (migrations/20261217140000_order_event_discount_removed.sql), placed right after `cancelled` as the contract has it. Rolled back.
begin;
select * from no_plan();

select ok(
  exists (
    select 1
    from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind' and e.enumlabel = 'discount_removed'
  ),
  'app.order_event_kind has discount_removed'
);

select is(
  (select array_agg(e.enumlabel::text order by e.enumsortorder)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind'
      and e.enumsortorder >= (select e2.enumsortorder from pg_enum e2 where e2.enumtypid = t.oid and e2.enumlabel = 'cancelled')),
  array[
    'cancelled', 'discount_removed', 'kitchen_ready', 'served', 'allergy_checked', 'event_vouched',
    'line_remade', 'kitchen_recalled', 'dish_refunded', 'kitchen_fired', 'change_corrected',
    'table_allergy', 'kitchen_closed_allowed'
  ],
  'it sits right after cancelled, where tamal_contracts.pos.OrderEventKind has it'
);

select * from finish();
rollback;
