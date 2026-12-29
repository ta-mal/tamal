import type { CashMovement, Order, Payment, Shift } from '@tamal/api-client';
import { isLeftReceipt } from './correctionNeeds';
import {
  atTable,
  crossStands,
  fixesOf,
  handInWorth,
  isCrossReceipt,
  leftPending,
  leftStands,
  writeOffStands,
} from './handIn';
import { chainFixes } from './uncountedCorrections';

/**
 * TM-2105 (proposed, recommended default "dolares"): what the dollar payments do to a drawer,
 * as the server has it (`tamal_pos_core.dollars.usd_moves`, contract section 5.15): pure, proven
 * on the shared cases (`dollars.vectors.test.ts`).
 */

export interface UsdMoves {
  /** Pesos to add to the drawer's expected cash: minus each dollar payment's `tendered`. */
  pesos: number;
  /** US cents that should be in the drawer. */
  usd: number;
}

const instant = (iso: string | undefined, unreadable: number): number => {
  const value = iso === undefined ? NaN : Date.parse(iso);
  return Number.isNaN(value) ? unreadable : value;
};

/** A dollar payment the waiter took at the table. */
function hers(pay: Payment | undefined, waiter: string): pay is Payment {
  return pay?.usd != null && atTable(pay) && pay.created_by === waiter;
}

/**
 * The dollar payments the shift's standing receipts receive whole: a `cash_in` from a waiter that
 * lists them (one of another open shift's cash only while it stands), whose amount with the
 * corrections of its chain still reaches what every payment of hers it names is worth. A receipt
 * below that brings none of her dollars. The server's `_covered_here`.
 */
function coveredHere(
  shiftId: string,
  movements: readonly CashMovement[],
  byId: ReadonlyMap<string, Payment>,
): Payment[] {
  const mine = movements.filter((m) => m.shift_id === shiftId);
  const fixes = chainFixes(mine);
  const got: Payment[] = [];
  for (const m of mine) {
    const who = m.from_staff_id;
    const covers = m.covers_payment_ids ?? [];
    if (m.kind !== 'cash_in' || who == null || covers.length === 0) continue;
    if (isCrossReceipt(m) && !crossStands(m)) continue;
    const named = covers
      .map((i) => byId.get(i))
      .filter((x): x is Payment => x !== undefined && atTable(x) && x.created_by === who);
    const worth = named.reduce((sum, x) => sum + handInWorth(x), 0);
    if (m.amount + (fixes.get(m.id) ?? 0) >= worth) got.push(...named.filter((x) => hers(x, who)));
  }
  return got;
}

/**
 * The dollar payments closed shifts left with a waiter that this drawer received: the standing
 * receipts and write-offs of that cash, by `created_at` then id, first reach what the close left
 * with her (`leftPending`) at a receipt of this shift. A partial receipt brings none; one
 * completed by a write-off brings them to no drawer. The server's `_left_here`.
 */
function leftHere(
  shiftId: string,
  movements: readonly CashMovement[],
  shifts: readonly Shift[],
  byId: ReadonlyMap<string, Payment>,
): Payment[] {
  const fixes = fixesOf(movements.filter((m) => leftStands(m)));
  const away = new Set(
    movements
      .filter((m) => isCrossReceipt(m) && crossStands(m))
      .flatMap((m) => m.covers_payment_ids ?? []),
  );
  const got: Payment[] = [];
  for (const closed of shifts) {
    for (const left of closed.close?.hand_ins_left ?? []) {
      if (left.payments == null || left.payments.length === 0) continue;
      const owed = leftPending(closed.id, left, movements);
      const taking = movements
        .filter(
          (m) =>
            m.from_shift_id === closed.id &&
            m.from_staff_id === left.staff_id &&
            ((isLeftReceipt(m) && leftStands(m)) || writeOffStands(m)),
        )
        .sort(
          (a, b) =>
            instant(a.created_at, Infinity) - instant(b.created_at, Infinity) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
      let running = 0;
      for (const m of taking) {
        running += m.amount + (isLeftReceipt(m) ? (fixes.get(m.id) ?? 0) : 0);
        if (owed > 0 && running >= owed) {
          if (isLeftReceipt(m) && m.shift_id === shiftId) {
            for (const x of left.payments) {
              const pay = byId.get(x.payment_id);
              if (!away.has(x.payment_id) && hers(pay, left.staff_id)) got.push(pay);
            }
          }
          break;
        }
      }
    }
  }
  return got;
}

/**
 * - A counted dollar payment taken at the drawer: the pesos lose `tendered` (they keep
 *   `amount + tip - tendered`, the change given in pesos); the dollars gain `usd.amount`.
 * - One a waiter took at the table: in the drawer whose standing receipt from her receives it
 *   whole, or, left with her by a closed shift, whose receipt completes what that close left;
 *   each payment once: the pesos lose `tendered`, the dollars gain `usd.amount`. Reversed before
 *   this drawer's close, as if never taken, unless the server stored that reversal after the
 *   close (`late`). Not received yet: in no drawer.
 *
 * `closeAt`: the shift's close (null: open); `counted` its counted payments (`countedPayments`);
 * `orders` every order the receipts may name; `shifts` the location's shifts held (a closed one
 * may have left a waiter's dollars); `late` the server's late reversals (a tablet has none).
 */
export function usdMoves(
  shiftId: string,
  closeAt: string | null,
  counted: readonly Payment[],
  orders: readonly Order[],
  movements: readonly CashMovement[],
  shifts: readonly Shift[] = [],
  late: ReadonlySet<string> = new Set(),
): UsdMoves {
  let pesos = 0;
  let usd = 0;
  for (const pay of counted) {
    if (pay.usd == null || atTable(pay)) continue;
    pesos -= pay.tendered ?? 0;
    usd += pay.usd.amount;
  }
  const byId = new Map(orders.flatMap((o) => (o.payments ?? []).map((p) => [p.id, p] as const)));
  const seen = new Set<string>();
  for (const pay of [
    ...coveredHere(shiftId, movements, byId),
    ...leftHere(shiftId, movements, shifts, byId),
  ]) {
    if (seen.has(pay.id) || pay.usd == null) continue;
    const gone = pay.reversal;
    const beforeClose =
      closeAt === null || gone == null || instant(gone.at, Infinity) <= instant(closeAt, -Infinity);
    if (gone != null && beforeClose && !late.has(pay.id)) continue;
    seen.add(pay.id);
    pesos -= pay.tendered ?? 0;
    usd += pay.usd.amount;
  }
  return { pesos, usd };
}
