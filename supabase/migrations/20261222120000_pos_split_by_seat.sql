-- TM-1289 (proposed, recommended default; contract v0.71.0, SplitMode.by_seat): a split by seat.
-- A line with a seat stays on its check; a line with no seat is shared by all the checks of the
-- split, its total, tax and discount divided evenly (money rule 10). The server computes the
-- amounts in tamal_contracts.money before it stores a document; the database only has to hold
-- the new value of the mode. `pos_order.split_mode` and the documents read and written by
-- app.pos_order_document and the push apply carry it as they carry the others.
-- The value is added at the end of the enum, and nothing in this migration uses it.

alter type app.split_mode add value if not exists 'by_seat';
