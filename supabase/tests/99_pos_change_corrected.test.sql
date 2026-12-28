-- #1810: "Corregir cambio" (migrations/20261228140000_pos_change_corrected.sql): `change_corrected` sits
-- right after kitchen_fired (then #1837's kitchen_closed_allowed), where tamal_contracts.pos.OrderEventKind
-- has it. The push storing one is apps/api/tests/pos/test_change_fix_db_1810.py. Rolled back.
begin;
select * from no_plan();

select ok(
  'change_corrected' = any (enum_range(null::app.order_event_kind)::text[]),
  'app.order_event_kind has change_corrected'
);

select is(
  (enum_range(null::app.order_event_kind))[array_position(enum_range(null::app.order_event_kind), 'kitchen_fired') + 1]::text,
  'change_corrected',
  'added right after kitchen_fired, where the contract has it (#1775''s table_allergy, then #1837''s kitchen_closed_allowed, come after it)'
);

select * from finish();
rollback;
