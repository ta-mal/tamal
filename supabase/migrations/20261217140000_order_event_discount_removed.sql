-- TM-847 (#847, contract v0.50.0, proposed): taking a discount or courtesy off a dish or an order
-- leaves a trail: a device writes an order event of the new kind `discount_removed` (`by`, `at`,
-- and `data`: the line's id, what the discount was and its reason). Without this value the
-- server could not store the event a tablet pushes.
--
-- A new value of app.order_event_kind, in the place tamal_contracts.pos.OrderEventKind has it
-- (after `cancelled`). Nothing in this migration uses it (an enum value added in a transaction
-- cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'discount_removed' after 'cancelled';
