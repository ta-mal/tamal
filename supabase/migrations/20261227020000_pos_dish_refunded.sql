-- #1679 (contract v0.147.0, proposed, recommended default "devolver-platillo", waiter loop r23):
-- "Devolver un platillo" on a closed bill adds an order event of the new kind `dish_refunded` (`by`,
-- `at`, the manager in `authorized_by` with the PIN proof, and `data`: `payment_id`, `shift_id`,
-- `items`, `amount`, `tip`, `cycle`). The bill and its payments are never rewritten. Without this
-- value the server could not store the event a device pushes. The rules are
-- tamal_pos_core.dish_refund; the database only keeps the facts.
--
-- A new value of app.order_event_kind, appended last. Nothing in this migration uses it (an enum value
-- added in a transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'dish_refunded';
