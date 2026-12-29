-- TM-2089 (proposed, recommended default, waiter loop r111): "Quitar" on a chip of the table's
-- allergy (a wrong tap: Nueces for Cacahuate).
--
-- A new value of app.order_event_kind, `table_allergy_cleared`, last (after #1775's
-- table_allergy), where tamal_contracts.pos.OrderEventKind has it. Its data is {event_ids,
-- allergens} (the table_allergy marks it saw and the codes it takes off) and its note the typed
-- words it takes off; stored as the push sends them, like any event (union by id, never
-- rewritten). The marks are never rewritten either. The reading (what still shows) is
-- tamal_pos_core.table_allergy and the tablets' tableAllergyOf; who may clear after a send (a
-- manager's pos.void) is tamal_pos_core.allergy_clear, which marks one without it `unproven`
-- through the existing pos_order_event.unproven column as it first arrives. Nothing else changes:
-- the push already stores every event with its kind, data, note and mark. No unit: nothing to tag
-- with app.tag (docs/tamal/02-data-model.md 3.4). Nothing in this migration uses the value (an
-- enum value added in a transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'table_allergy_cleared';
