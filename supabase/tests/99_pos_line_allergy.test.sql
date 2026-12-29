-- #1547: a line's allergy (pos_order_line.allergy, migrations/20261226020000_pos_line_allergy.sql)
-- and the event kind `allergy_checked`, right after `served`. The push and the document carry the
-- allergy: apps/api/tests/pos/test_line_allergy_db.py. Rolled back.
begin;
select * from no_plan();

select has_column('public', 'pos_order_line', 'allergy', 'a line has its allergy');
select col_type_is('public', 'pos_order_line', 'allergy', 'jsonb', 'kept as the contract writes it');
select col_is_null('public', 'pos_order_line', 'allergy', 'null: none marked');

select ok(
  exists (
    select 1
    from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind' and e.enumlabel = 'allergy_checked'
  ),
  'app.order_event_kind has allergy_checked'
);

select is(
  (select array_agg(e.enumlabel::text order by e.enumsortorder)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'order_event_kind'
      and e.enumsortorder >= (select e2.enumsortorder from pg_enum e2 where e2.enumtypid = t.oid and e2.enumlabel = 'served')
      -- up to kitchen_fired: values added after it (#1817's picked_up and later) are their own tests'
      and e.enumsortorder <= (select e3.enumsortorder from pg_enum e3 where e3.enumtypid = t.oid and e3.enumlabel = 'kitchen_fired')),
  array['served', 'allergy_checked', 'event_vouched', 'line_remade', 'kitchen_recalled',
        'dish_refunded', 'kitchen_fired'],
  'it sits right after served'
);

select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure) like '%''allergy'', l.allergy%',
  'the order document answers the line''s allergy'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure) like '%nullif(j -> ''allergy'', ''null'')%',
  'a push stores the allergy of a new line'
);

select * from finish();
rollback;
