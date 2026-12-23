import type { Location, Order, Shift } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { KEPT_PREFIX } from './apply';
import { readState } from './orderStore';
import { ordersTaken, saleShiftId, shiftsById } from './shiftRules';
import { heldOrders, heldShifts } from './shiftStore';

/**
 * #1427: the orders a corte of a closed shift is worked out from, kept when the shift is closed.
 *
 * A pull drops the orders of a closed shift from the tablet (`apply.ts` `pruneOrders`), so a
 * corte worked out from the orders the tablet holds after that lists no sale and no payment
 * method (the drawer's expected cash stays right: the close keeps it). The cashier counted the
 * shift against those orders (contract 03 section 5.5, "a closed shift's report is what its
 * cashier counted"), so the tablet saves the shift's orders, the sold and the paid into it, with
 * the close, and the corte reads them back next to the orders the tablet still holds. A copy the
 * tablet still holds always wins (a reopen, a refund, a later payment), so the corte is the
 * server's sum whenever the tablet has the orders, and what was counted when it has dropped them.
 * The row goes with its shift (`apply.ts` `pruneShifts`).
 */

/** The key of the orders kept for a shift in `local_state`; `apply.ts` drops them with it. */
const keyOf = (shiftId: string): string => `${KEPT_PREFIX}${shiftId}`;

/**
 * The statement that saves the shift's orders, worked out from the orders the tablet holds at
 * the close (in the same batch as the close).
 */
export async function keepOrders(db: LocalDb, closed: Shift): Promise<SqlStatement> {
  const location = await readState<Location>(db, 'location');
  const weekdays = location?.closed_weekdays ?? [];
  const known = shiftsById([...(await heldShifts(db)), closed]);
  const ours = (await heldOrders(db)).filter((o) => o.location_id === closed.location_id);
  const taken = ordersTaken(closed, ours, known, weekdays);
  const sold = ours.filter((o) => saleShiftId(o, [...known.values()]) === closed.id);
  const kept = [...new Map([...taken, ...sold].map((order) => [order.id, order])).values()];
  return {
    sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES (?, ?)`,
    params: [keyOf(closed.id), JSON.stringify(kept)],
  };
}

/** The orders the tablet holds and, for a closed shift, those it kept at the close (held ones win). */
export async function withKeptOrders(
  db: LocalDb,
  shift: Shift,
  held: readonly Order[],
): Promise<readonly Order[]> {
  if (shift.close == null) return held;
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = ?`, [keyOf(shift.id)]);
  if (row === undefined) return held;
  const have = new Set(held.map((order) => order.id));
  const kept = (JSON.parse(String(row.value)) as Order[]).filter((order) => !have.has(order.id));
  return [...held, ...kept];
}
