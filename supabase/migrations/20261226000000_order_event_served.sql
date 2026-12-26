-- #1543 (contract v0.103.0, proposed): a waiter's tap on a table tile's "Lista para servir" adds
-- an order event of the new kind `served` (`by`, `at`, and `data`: the lines that went to the
-- table). Without this value the server could not store the event a device pushes.
--
-- A new value of app.order_event_kind, in the place tamal_contracts.pos.OrderEventKind has it:
-- right after `kitchen_ready`. Nothing in this migration uses it (an enum value added in a
-- transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'served' after 'kitchen_ready';
