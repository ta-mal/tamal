import type { CashMovement, Location, Order, Shift } from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import type { PendingHandIn } from './handIn';
import { readState } from './orderStore';
import { ordersTaken, shiftsById, tableCashOf } from './shiftRules';

/**
 * #1511 (proposed, recommended default "cualquier-turno"): a waiter's tablet charges her cash at
 * the table into the shift it has on hand (`readPaymentShift`), which can be an older open shift
 * (one nobody closed, or another register's drawer) when it has not pulled the cashier's newest
 * one yet. The charge is never held back for that. Instead any open shift of the location sees
 * that cash and its "Recibir" takes it: a `cash_in` in the receiving shift that names the shift
 * it was charged in (`from_shift_id`) and the payments (`covers_payment_ids`, `isCrossReceipt`).
 * The cash enters the receiving drawer's count; the sale stays the other shift's. The server
 * checks the location and the permission (`pos.cash_movement`) and flags a payment received
 * twice (`duplicate_hand_in`).
 */

/** One waiter's cash still to hand over that her tablet charged into another open shift. */
export interface OtherHandIn {
  /** The open shift it was charged in, and who opened it (its drawer's cashier). */
  shiftId: string;
  openedBy: string;
  /** Her cash at the table there, as that shift reads it (`tableCash`). */
  hand: PendingHandIn;
}

/**
 * Every cash movement the device holds that the server did not refuse (`cash_pending.refused`,
 * #1505): a refused receipt settles nothing, in its own shift or in the one it names.
 */
export async function allStandingMovements(db: LocalDb): Promise<CashMovement[]> {
  const rows = await db.query(
    `SELECT doc FROM pos_cash_movement
      WHERE id NOT IN (SELECT movement_id FROM cash_pending WHERE refused IS NOT NULL)`,
  );
  return rows
    .map((row) => JSON.parse(String(row.doc)) as CashMovement)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
}

/**
 * What waiters still hold of the cash charged into the location's OTHER open shifts (not
 * `shift`), by shift and person (`OtherHandIn`), only what names its payments (a hand with a
 * receipt from before v0.93.0 is left to its own drawer). Never part of `shift`'s count or close.
 */
export async function otherHandInsOf(db: LocalDb, shift: Shift): Promise<OtherHandIn[]> {
  const rows = await db.query(`SELECT doc FROM pos_shift WHERE status != 'stale'`);
  const held = rows.map((row) => JSON.parse(String(row.doc)) as Shift);
  const others = held
    .filter((s) => s.status === 'open' && s.location_id === shift.location_id && s.id !== shift.id)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (others.length === 0) return [];
  const known = shiftsById([...held, shift]);
  const weekdays = (await readState<Location>(db, 'location'))?.closed_weekdays ?? [];
  const orders = (await db.query(`SELECT doc FROM pos_order`))
    .map((row) => JSON.parse(String(row.doc)) as Order)
    .filter((o) => o.location_id === shift.location_id);
  const movements = await allStandingMovements(db);
  return others.flatMap((other) =>
    tableCashOf(other, ordersTaken(other, orders, known, weekdays), movements, known, weekdays)
      .hands.filter((h) => h.pending > 0 && !h.legacy)
      .map((hand) => ({ shiftId: other.id, openedBy: other.opened_by, hand })),
  );
}
