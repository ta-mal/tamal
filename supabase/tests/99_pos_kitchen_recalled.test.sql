-- #1658: "Volver a cocina" (migrations/20261226180000_pos_kitchen_recalled.sql): `kitchen_recalled` is a
-- value of app.order_event_kind, last, where tamal_contracts.pos.OrderEventKind has it. The push storing
-- one is apps/api/tests/pos/test_kitchen_recalled_db.py. Rolled back.
begin;
select * from no_plan();

select ok(
  exists (
    select 1
    from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind' and e.enumlabel = 'kitchen_recalled'
  ),
  'app.order_event_kind has kitchen_recalled'
);

select is(
  (select array_agg(e.enumlabel::text order by e.enumsortorder)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind'
      and e.enumsortorder >= (select e2.enumsortorder from pg_enum e2 where e2.enumtypid = t.oid and e2.enumlabel = 'line_remade')
      -- up to kitchen_fired: values added after it (#1810's change_corrected, #1817's picked_up) are their own tests'
      and e.enumsortorder <= (select e3.enumsortorder from pg_enum e3 where e3.enumtypid = t.oid and e3.enumlabel = 'kitchen_fired')),
  array['line_remade', 'kitchen_recalled', 'dish_refunded', 'kitchen_fired'],
  'kitchen_recalled sits right after line_remade (then #1679''s dish_refunded and #1649''s kitchen_fired)'
);

select * from finish();
rollback;
