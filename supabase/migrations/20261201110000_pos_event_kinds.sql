-- TM-257: what happened to a ticket on its way to paper (contract v0.3, 03-api-contract section
-- 5.6). New values of app.order_event_kind, in the place tamal_contracts.pos.OrderEventKind has
-- them. They are in their own migration because Postgres does not let a transaction use an enum
-- value it has just added; the rest of v0.3 is in the next file.

alter type app.order_event_kind add value 'print_failed' after 'receipt_printed';
alter type app.order_event_kind add value 'print_rerouted' after 'print_failed';
alter type app.order_event_kind add value 'reprinted' after 'print_rerouted';
