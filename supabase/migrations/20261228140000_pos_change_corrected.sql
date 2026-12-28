-- #1810 (contract v0.203.0, proposed, recommended default "corregir-cambio", waiter loop r46):
-- "Corregir cambio" on a paid cash sale adds an order event of the new kind `change_corrected`
-- (`by`, `at`, a manager in `authorized_by` with the PIN proof when needed, and `data`:
-- `payment_id`, `shift_id`, `change_given`). The payment is never rewritten. Without this value
-- the server could not store the event a device pushes. The rules (which correction counts, in
-- which drawer, who may write one) are tamal_pos_core.change_fix; the database only keeps the
-- facts.
--
-- A new value of app.order_event_kind, appended last. Nothing in this migration uses it (an enum
-- value added in a transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'change_corrected';
