-- #1502 (proposed, recommended default "dar-por-perdido"; contract v0.96.0): a manager writes off
-- the cash a closed shift left with a waiter (pos_shift.close_hand_ins_left) that nobody will hand
-- over: a pos_cash_movement of the new kind `write_off` (tamal_contracts.pos.CashMovementKind),
-- naming the waiter (from_staff_id) and the closed shift (from_shift_id). It moves no drawer.
--
-- A new value of app.cash_movement_kind, after `correction`, where the contract has it. Nothing in
-- this migration uses it (an enum value added in a transaction cannot be used in the same one):
-- 20261225180100_pos_write_off.sql does.

alter type app.cash_movement_kind add value if not exists 'write_off' after 'correction';
