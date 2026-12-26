-- #1580 (proposed, recommended default): a manager vouches for an order event the server marked
-- `unproven` (#1575). A new value of app.order_event_kind, `event_vouched`, in the place
-- tamal_contracts.pos.OrderEventKind has it: right after `allergy_checked`. Its `data` is
-- `{event_id, cycle}`; `authorized_by` and `authorization_proof` carry the manager's PIN proof, in
-- the columns every event already has. The marked event keeps its mark (the table stays
-- append-only); the push and the document need no change, since they store and answer every
-- event's kind, data, authorizer, proof and mark as they are. Nothing in this migration uses the
-- value (an enum value added in a transaction cannot be used in the same one).

alter type app.order_event_kind add value if not exists 'event_vouched' after 'allergy_checked';
