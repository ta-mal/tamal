-- #1811: "Pasar a…" (migrations/20261230030000_pos_kitchen_moved.sql): `kitchen_moved` is a value of
-- app.order_event_kind, last, where tamal_contracts.pos.OrderEventKind has it, and
-- app.pos_push_stations answers only the service role. The push storing a move and the stations it
-- reads are apps/api/tests/pos/test_kitchen_moved_db_1811.py. Rolled back.
begin;
select plan(4);

select ok(
  'kitchen_moved' = any (enum_range(null::app.order_event_kind)::text[]),
  'a dish moved to another station is an order event'
);
select is(
  (enum_range(null::app.order_event_kind))[cardinality(enum_range(null::app.order_event_kind))]::text,
  'kitchen_moved',
  'added last, right after #1775''s table_allergy, where the contract has it'
);
select ok(
  has_function_privilege('service_role', 'app.pos_push_stations(uuid)', 'execute'),
  'the push reads the location''s stations as the service role'
);
select ok(
  not has_function_privilege('authenticated', 'app.pos_push_stations(uuid)', 'execute'),
  'a person''s session cannot list another location''s stations through it'
);

select * from finish();
rollback;
