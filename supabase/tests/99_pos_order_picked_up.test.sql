-- #1817: "Entregar" on a take-out paid before pickup is the order event `picked_up`
-- (migrations/20261229150000_pos_order_picked_up.sql). The push stores it with its order:
-- apps/api/tests/pos/test_picked_up_event_db.py. Rolled back.
begin;
select plan(2);

select ok(
  'picked_up' = any (enum_range(null::app.order_event_kind)::text[]),
  '"Entregar" is an order event'
);
select is(
  array_position(enum_range(null::app.order_event_kind)::text[], 'picked_up'),
  array_position(enum_range(null::app.order_event_kind)::text[], 'table_allergy') + 1,
  'right after #1775''s table_allergy, where the contract has it'
);

select * from finish();
rollback;
