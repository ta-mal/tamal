-- #1810: "Corregir cambio" (migrations/20261227220000_pos_change_corrected.sql): `change_corrected` is
-- the last value of app.order_event_kind, right after kitchen_fired, where tamal_contracts.pos.OrderEventKind
-- has it. The push storing one is apps/api/tests/pos/test_change_fix_db_1810.py. Rolled back.
begin;
select * from no_plan();

select ok(
  'change_corrected' = any (enum_range(null::app.order_event_kind)::text[]),
  'app.order_event_kind has change_corrected'
);

select is(
  (enum_range(null::app.order_event_kind))[cardinality(enum_range(null::app.order_event_kind))]::text,
  'change_corrected',
  'added last, right after kitchen_fired, where the contract has it'
);

select * from finish();
rollback;
