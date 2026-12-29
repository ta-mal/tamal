-- #1810: "Corregir cambio" (migrations/20261228140000_pos_change_corrected.sql): `change_corrected` sits
-- right after kitchen_fired in app.order_event_kind, where tamal_contracts.pos.OrderEventKind has it
-- (#1817's picked_up comes after it). The push storing one is
-- apps/api/tests/pos/test_change_fix_db_1810.py. Rolled back.
begin;
select * from no_plan();

select ok(
  'change_corrected' = any (enum_range(null::app.order_event_kind)::text[]),
  'app.order_event_kind has change_corrected'
);

select is(
  array_position(enum_range(null::app.order_event_kind)::text[], 'change_corrected'),
  array_position(enum_range(null::app.order_event_kind)::text[], 'kitchen_fired') + 1,
  'right after kitchen_fired, where the contract has it (#1775''s table_allergy, then #1817''s picked_up, come after it)'
);

select * from finish();
rollback;
