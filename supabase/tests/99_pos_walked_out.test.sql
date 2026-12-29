-- #1994: "Se fue sin pagar" (migrations/20261230050000_pos_walked_out.sql): `walked_out` is a
-- value of app.order_event_kind, last (after #1775's table_allergy), where
-- tamal_contracts.pos.OrderEventKind has it. The push storing one and its sales facts are
-- apps/api/tests/pos/test_walkout_db_1994.py. Rolled back.
begin;
select plan(2);

select ok(
  'walked_out' = any (enum_range(null::app.order_event_kind)::text[]),
  'a guest who left without paying is an order event'
);
select is(
  (enum_range(null::app.order_event_kind))[cardinality(enum_range(null::app.order_event_kind))]::text,
  'walked_out',
  'added last, right after table_allergy, where the contract has it'
);

select * from finish();
rollback;
