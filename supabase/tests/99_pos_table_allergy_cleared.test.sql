-- TM-2089: "Quitar" on the table's allergy (migrations/20261230280000_pos_table_allergy_cleared.sql):
-- `table_allergy_cleared` is a value of app.order_event_kind, right after #1817's picked_up, where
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
  array_position(enum_range(null::app.order_event_kind)::text[], 'table_allergy_cleared'),
  array_position(enum_range(null::app.order_event_kind)::text[], 'picked_up') + 1,
  'right after picked_up, where the contract has it'
);

select * from finish();
rollback;
