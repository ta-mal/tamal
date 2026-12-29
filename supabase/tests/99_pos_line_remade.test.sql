-- #1597: "Rehacer" (migrations/20261226110000_pos_line_remade.sql): the event kind `line_remade`, last;
-- the server's cost of the dish thrown away (pos_order_event.waste_cost), set once with the event; and
-- the push's reader of the dishes' recipe costs. The push and the document carry the cost:
-- apps/api/tests/pos/test_line_remade_db.py. Rolled back.
begin;
select * from no_plan();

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
  'line_remade sits after event_vouched (then #1658''s kitchen_recalled, #1679''s dish_refunded and #1649''s kitchen_fired), where tamal_contracts.pos.OrderEventKind has it'
);

select has_column('public', 'pos_order_event', 'waste_cost', 'an event has the server''s cost of a remade dish');
select col_type_is('public', 'pos_order_event', 'waste_cost', 'bigint', 'in centavos');
select col_is_null('public', 'pos_order_event', 'waste_cost', 'null: no cost');
select has_trigger('public', 'pos_order_event', 'no_row_mutation', 'still append-only: the cost never changes');
select ok(
  exists (select 1 from pg_constraint where conname = 'pos_order_event_waste_cost_range'),
  'a cost is never negative'
);

select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure) like '%''waste_cost'', e.waste_cost%',
  'the order document answers the event''s cost'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%(j ->> ''waste_cost'')::bigint%',
  'a push stores the cost of a new event'
);

select ok(
  (select p.prosecdef from pg_proc p where p.oid = 'app.pos_push_dish_costs(uuid, uuid[], date[])'::regprocedure),
  'the push''s cost reader is a definer'
);
select ok(has_function_privilege('service_role', 'app.pos_push_dish_costs(uuid, uuid[], date[])', 'execute'),
  'the push (service_role) reads the costs');
select ok(not has_function_privilege('authenticated', 'app.pos_push_dish_costs(uuid, uuid[], date[])', 'execute'),
  'no signed-in caller reads them through it');
select ok(not has_function_privilege('anon', 'app.pos_push_dish_costs(uuid, uuid[], date[])', 'execute'),
  'nor anyone else');

select * from finish();
rollback;
