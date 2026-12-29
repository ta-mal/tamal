-- #1994 (proposed, recommended default "fuga-gerente", waiter loop r98): "Se fue sin pagar", a
-- guest who left without paying the rest of the bill. A manager's PIN closes the bill on the
-- device (status `closed`, a `closed` event) and adds an order event of the new kind
-- `walked_out` at the same instant: `data` {cycle, amount}, `authorized_by` with its proof
-- (`pos.void`), an optional note. Without this value the server could not store the event a
-- device pushes.
--
-- A new value of app.order_event_kind, `walked_out`, last (after #1775's table_allergy), where
-- tamal_contracts.pos.OrderEventKind has it. Stored as the push sends it, like any event (union
-- by id, never rewritten). What it means for the money (the payments taken stay sales, what the
-- bill still owes is no sale, the dishes stay cooked) is tamal_pos_core.walkout, which the sales
-- facts read (mermia_api.pos.sales_facts): the database only keeps the facts. No unit: nothing
-- to tag with app.tag (docs/tamal/02-data-model.md 3.4). Nothing in this migration uses the value
-- (an enum value added in a transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'walked_out';
