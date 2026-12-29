-- #1775: "Alergia en la mesa" (migrations/20261229000000_pos_table_allergy.sql): `table_allergy` is a
-- value of app.order_event_kind, right after change_corrected (then #1817's picked_up), where
-- tamal_contracts.pos.OrderEventKind has it. The push
-- storing one and the document answering it are apps/api/tests/pos/test_table_allergy_db.py.
-- Rolled back.
begin;
select plan(2);

select ok(
  'table_allergy' = any (enum_range(null::app.order_event_kind)::text[]),
  'a table''s allergy is an order event'
);
select is(
  array_position(enum_range(null::app.order_event_kind)::text[], 'table_allergy'),
  array_position(enum_range(null::app.order_event_kind)::text[], 'change_corrected') + 1,
  'right after change_corrected, where the contract has it (#1817''s picked_up comes after it)'
);

select * from finish();
rollback;
