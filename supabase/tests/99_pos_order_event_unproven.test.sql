-- #1575: the server's mark on an order event whose person it could not prove
-- (pos_order_event.unproven, migrations/20261226030000_pos_order_event_unproven.sql). Set once with
-- the event: the table stays append-only. The push and the document carry the mark:
-- apps/api/tests/pos/test_kitchen_event_proof_db.py. Rolled back.
begin;
select * from no_plan();

select has_column('public', 'pos_order_event', 'unproven', 'an event has the server''s mark');
select col_type_is('public', 'pos_order_event', 'unproven', 'boolean', 'a yes or no');
select col_not_null('public', 'pos_order_event', 'unproven', 'never unknown');
select col_default_is('public', 'pos_order_event', 'unproven', 'false', 'unmarked unless the server marks it');

select has_trigger('public', 'pos_order_event', 'no_row_mutation', 'still append-only: the mark never changes');

select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure) like '%''unproven'', e.unproven%',
  'the order document answers the event''s mark'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%coalesce((j ->> ''unproven'')::boolean, false)%',
  'a push stores the mark of a new event'
);

select * from finish();
rollback;
