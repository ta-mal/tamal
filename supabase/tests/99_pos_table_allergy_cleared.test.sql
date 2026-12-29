-- TM-2089: "Quitar" on the table's allergy (migrations/20261230090000_pos_table_allergy_cleared.sql):
-- `table_allergy_cleared` is a value of app.order_event_kind, last, where
-- tamal_contracts.pos.OrderEventKind has it. The push storing one, and the server's mark on one
-- without a manager after a send, are apps/api/tests/pos/test_table_allergy_cleared_db.py.
-- Rolled back.
begin;
select plan(2);

select ok(
  'table_allergy_cleared' = any (enum_range(null::app.order_event_kind)::text[]),
  'taking a table''s allergy off is an order event'
);
select is(
  (enum_range(null::app.order_event_kind))[cardinality(enum_range(null::app.order_event_kind))]::text,
  'table_allergy_cleared',
  'added last, right after table_allergy, where the contract has it'
);

select * from finish();
rollback;
