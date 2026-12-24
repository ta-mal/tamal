-- TM-1407 (contract v0.74.0, proposed): a Cocina screen taps "Listo" on a sent ticket and adds an
-- order event of the new kind `kitchen_ready` (`by`, `at`, and `data`: the station and the lines).
-- Without this value the server could not store the event a device pushes.
--
-- A new value of app.order_event_kind, in the place tamal_contracts.pos.OrderEventKind has it
-- (after `qr_checkout_ended`, which only the server writes and has no database value yet, so
-- after `discount_removed`, the last one the database has). Nothing in this migration uses it
-- (an enum value added in a transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'kitchen_ready' after 'discount_removed';
