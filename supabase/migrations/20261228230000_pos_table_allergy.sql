-- #1775 (proposed, recommended default, waiter loop r39; contract v0.217.0): "Alergia en la mesa".
-- A guest's allergy marked once for the whole table, from the order's header: every dish of the
-- order, sent or to be sent, shows it on the kitchen and bar tickets.
--
-- A new value of app.order_event_kind, `table_allergy`, last (after #1810's change_corrected), where tamal_contracts.pos.OrderEventKind
-- has it. Its data is {allergens} (codes of the fixed allergen list) and its note is what "Otra" is,
-- as typed; both are stored as the push sends them, like any event (union by id, never rewritten).
-- The reading (every mark of the order put together) is tamal_pos_core.table_allergy and the
-- tablets' tableAllergyOf; the database only keeps the facts. Nothing else changes: the order's
-- document already answers every event with its kind, data and note, and the push already stores
-- them. No unit: nothing to tag with app.tag (docs/tamal/02-data-model.md 3.4). Nothing in this
-- migration uses the value (an enum value added in a transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'table_allergy';
