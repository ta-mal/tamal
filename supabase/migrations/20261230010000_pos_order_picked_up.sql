-- #1817 (approved by ERMO 2026-12-27, waiter loop r49, "para-llevar-en-mesas"; contract note TM-1817): a
-- take-out paid before pickup stays on Mesas until a person taps "Entregar".
--
-- A new value of app.order_event_kind, `picked_up`, after #1775's `table_allergy`, where
-- tamal_contracts.pos.OrderEventKind has it. Its data is {}. It is stored like any event (a row of
-- pos_order_event, added by id, never changed); who may tap it (`pos.sell`) and when the order was handed
-- over (the earliest one) are tamal_pos_core's rules (flags.SELLING_EVENTS, handed_out). Nothing in this
-- migration uses the new value (an enum value cannot be used in the transaction that adds it).
--
-- "+ Agregar" needs nothing here: its bill is a take-out of its own whose `opened` event carries
-- `data.add_on_of` (the jsonb `data` every event already has).

alter type app.order_event_kind add value if not exists 'picked_up';
