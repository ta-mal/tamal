-- #1775: "Alergia en la mesa" (migrations/20261229000000_pos_table_allergy.sql): `table_allergy` is a
-- value of app.order_event_kind, after change_corrected (then #1994's walked_out), where tamal_contracts.pos.OrderEventKind has it. The push
-- storing one and the document answering it are apps/api/tests/pos/test_table_allergy_db.py.
-- Rolled back.
begin;
select plan(2);

select ok(
  'table_allergy' = any (enum_range(null::app.order_event_kind)::text[]),
  'a table''s allergy is an order event'
);
select is(
  (enum_range(null::app.order_event_kind))[cardinality(enum_range(null::app.order_event_kind)) - 1]::text,
  'table_allergy',
  'added right after change_corrected, where the contract has it (#1994''s walked_out comes after it)'
);

select * from finish();
rollback;
