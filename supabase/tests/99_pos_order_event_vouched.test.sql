-- #1580: the event kind `event_vouched` (migrations/20261226050000_pos_order_event_vouched.sql),
-- right after `allergy_checked`. The push stores it and its mark:
-- apps/api/tests/pos/test_kitchen_event_vouch_db.py. Rolled back.
begin;
select * from no_plan();

select ok(
  exists (
    select 1
    from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind' and e.enumlabel = 'event_vouched'
  ),
  'app.order_event_kind has event_vouched'
);

select is(
  (select array_agg(e.enumlabel::text order by e.enumsortorder)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind'
      and e.enumsortorder >= (select e2.enumsortorder from pg_enum e2 where e2.enumtypid = t.oid and e2.enumlabel = 'allergy_checked')
      -- up to kitchen_fired: values added after it (#1810's change_corrected, #1817's picked_up) are their own tests'
      and e.enumsortorder <= (select e3.enumsortorder from pg_enum e3 where e3.enumtypid = t.oid and e3.enumlabel = 'kitchen_fired')),
  array['allergy_checked', 'event_vouched', 'line_remade', 'kitchen_recalled', 'dish_refunded', 'kitchen_fired'],
  'it sits right after allergy_checked (then #1597''s line_remade)'
);

select * from finish();
rollback;
