-- #1658 (contract v0.138.0, proposed, recommended default, waiter loop r20): "Volver a cocina" on a
-- ticket of Cocina's "Listas" adds an order event of the new kind `kitchen_recalled` (`by`, `at`, and
-- `data`: `station_id` and `event_ids`, the `kitchen_ready` events it takes back, which stay as they
-- were). Without this value the server could not store the event a device pushes. The rules are
-- tamal_pos_core.kitchen_recall; the database only keeps the facts.
--
-- A new value of app.order_event_kind, appended last. Nothing in this migration uses it (an enum value
-- added in a transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'kitchen_recalled';
