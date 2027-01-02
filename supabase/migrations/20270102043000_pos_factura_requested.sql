-- TM-2325 (proposed, recommended default "factura-unica", waiter loop r168; contract note
-- TM-2325): a factura asked on one tablet reads "Factura pedida" on every tablet, and Caja lists
-- each check once.
--
-- 1. A new value of app.order_event_kind, `factura_requested`, last (after #1994's walked_out),
--    where tamal_contracts.pos.OrderEventKind has it. Its data is {check_id}: a bare fact, never
--    the RFC, the email or anything else the guest gave (those stay in pos_factura_request,
--    contract 5.16). Stored as the push sends it, like any event (a row of pos_order_event, added
--    by id, never changed); when a check was asked for (the earliest one) is
--    tamal_pos_core.factura's rule. No permission: nothing in flags. Nothing in this migration
--    uses the new value (an enum value cannot be used in the transaction that adds it).
-- 2. An index for the checks of the pending list: the backend folds every request of each check
--    that has one pending into one row (tamal_pos_core.factura.fold_requests) and marks the
--    check's other pending requests done with the row, so it reads a check's requests by order.
--    No personal data is indexed.

alter type app.order_event_kind add value if not exists 'factura_requested';

create index pos_factura_request_order_idx
  on public.pos_factura_request (tenant_id, order_id, check_id);
