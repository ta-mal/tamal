-- #1649: a take-out for later (pos_order.pickup_at, pickup_changed_at, pickup_due_at and the
-- `kitchen_fired` event, migrations/20261227110000_pos_order_pickup.sql). The push and the document
-- carry them: apps/api/tests/pos/test_order_pickup_db.py. Rolled back.
begin;
select * from no_plan();

select has_column('public', 'pos_order', 'pickup_at', 'an order has when its guest comes');
select col_type_is('public', 'pos_order', 'pickup_at', 'timestamp with time zone', 'an instant');
select col_is_null('public', 'pos_order', 'pickup_at', 'null: now');
select has_column('public', 'pos_order', 'pickup_changed_at', 'and its own clock');
select col_type_is('public', 'pos_order', 'pickup_changed_at', 'timestamp with time zone', 'an instant');
select has_column('public', 'pos_order', 'pickup_due_at', 'and the server''s reading of it');
select col_type_is('public', 'pos_order', 'pickup_due_at', 'timestamp with time zone', 'an instant');

select ok(
  'kitchen_fired' = any (enum_range(null::app.order_event_kind)::text[]),
  '"Mandar ya" is an order event'
);
select is(
  array_position(enum_range(null::app.order_event_kind)::text[], 'kitchen_fired'),
  array_position(enum_range(null::app.order_event_kind)::text[], 'dish_refunded') + 1,
  'right after dish_refunded, where the contract has it (#1810''s change_corrected, #1775''s table_allergy and #1817''s picked_up come after it)'
);

select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure)
    like '%''pickup_due_at'', o.pickup_due_at%',
  'the order document answers the pickup time and the server''s reading'
);
select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure)
    like '%''pickup'', o.pickup_changed_at%',
  'and its clock'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%pickup_due_at = excluded.pickup_due_at%',
  'a push stores and updates them'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%pickup_changed_at = excluded.pickup_changed_at%',
  'with the clock'
);

select * from finish();
rollback;
