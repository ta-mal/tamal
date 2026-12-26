-- #1576 (proposed, recommended default "propina-tuya"; contract v0.111.0): the cashier pays a
-- waiter her card tips from the drawer when she hands in her cash ("Recibir"): a
-- pos_cash_movement of the new kind `tip_payout` (tamal_contracts.pos.CashMovementKind), naming
-- the waiter (from_staff_id) and the card payments whose tips it pays (covers_payment_ids). It
-- leaves the drawer like a cash_out.
--
-- A new value of app.cash_movement_kind, after `write_off`, where the contract has it. Nothing in
-- this migration uses it (an enum value added in a transaction cannot be used in the same one):
-- 20261226040100_pos_tip_payout.sql does.

alter type app.cash_movement_kind add value if not exists 'tip_payout' after 'write_off';
