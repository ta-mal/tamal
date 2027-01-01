import type {
  AfterClose,
  AfterCloseKind,
  Centavos,
  Order,
  Payment,
  Shift,
  StrayPayment,
} from '@tamal/api-client';
import { changedPayments } from './changeMethod';
import { atTable } from './handIn';
import { countsAsVoid, voidedGross } from './orderDocs';
import { drawerOf, firstEndOf, isCounted, readMs, type Shifts } from './shiftRules';

/**
 * The three long lists of a corte a tablet can work out (#832), as the server has them
 * (`tamal_pos_core.shift_report`: `stray_payments`, `_after_close`, `_paid_into_closed`, with
 * the cap of `_kept`). `moved_sales` needs the server's receipts and stays the server's.
 * `shiftReport.vectors.test.ts` proves every row and every cap on the server's own cases.
 *
 * A tablet lists what it holds: a closed shift's orders leave it after the drawer's reach
 * (`apply.ts`), and the server's corte, which has them all, replaces this one when it syncs.
 */

/** At most this many rows in each list of a corte (`SHIFT_REPORT_LIST_MAX`). */
export const LIST_MAX = 50;

/**
 * An instant as the server compares it, microseconds included, so a change under a millisecond
 * after a close is listed here as there (#966). A time that cannot be read is "late"
 * (`unreadable`), so its row is listed, never dropped without a word; the rules read it the
 * same way (`readMs`, #989).
 */
const ms = readMs;
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The turn each kind takes when the cap cuts a list (`_KIND_TURN`). */
const KIND_TURN: Record<AfterCloseKind, number> = {
  cancelled: 0,
  reopened: 1,
  voided: 2,
  refunded: 3,
  paid: 4,
  closed: 5,
};
const ABOUT_AN_ORDER: ReadonlySet<AfterCloseKind> = new Set(['cancelled', 'reopened', 'voided']);

/**
 * Each rank is compared left to right; the list's own order breaks a tie (`_kept`). Ranks are
 * exact (bigint): an amount plus a tip can pass 2^53, where plain numbers tie wrongly (#991).
 */
function keepRanked<T>(rows: readonly T[], ranks: readonly (readonly bigint[])[]): T[] {
  if (rows.length <= LIST_MAX) return [...rows];
  const compare = (a: readonly bigint[], b: readonly bigint[]): number => {
    for (const [i, x] of a.entries()) {
      const y = b[i] ?? 0n;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  };
  const order = rows
    .map((_, i) => i)
    .sort((a, b) => compare(ranks[a] ?? [], ranks[b] ?? []) || a - b);
  const keep = new Set(order.slice(0, LIST_MAX));
  return rows.filter((_, i) => keep.has(i));
}

export const omittedOf = (rows: readonly unknown[]): number => Math.max(0, rows.length - LIST_MAX);

/**
 * The live payments of the location's orders of the shift's business date that name no shift
 * of the location (#292): in no number. By `created_at` then id, at most `LIST_MAX` kept, the
 * biggest (`amount` + `tip`) first.
 */
export function strayPayments(
  shift: Shift,
  orders: readonly Order[],
  known: Shifts,
): { all: StrayPayment[]; kept: StrayPayment[] } {
  const found: { pay: Payment; order: Order }[] = [];
  for (const order of orders) {
    if (order.location_id !== shift.location_id || order.business_date !== shift.business_date) {
      continue;
    }
    for (const pay of order.payments ?? []) {
      if (pay.reversal == null && !known.has(pay.shift_id)) found.push({ pay, order });
    }
  }
  found.sort((a, b) => ms(a.pay.created_at) - ms(b.pay.created_at) || byText(a.pay.id, b.pay.id));
  const all = found.map(({ pay, order }): StrayPayment => ({
    order_id: order.id,
    folio: order.folio,
    payment_id: pay.id,
    method: pay.method,
    amount: pay.amount,
    tip: pay.tip ?? (0 as StrayPayment['tip']),
    shift_id: pay.shift_id,
  }));
  return {
    all,
    kept: keepRanked(
      all,
      all.map((s) => [-(BigInt(s.amount) + BigInt(s.tip))]),
    ),
  };
}

function paidRow(
  order: Order,
  pay: Payment,
  known: Shifts,
  weekdays: readonly number[],
  at: string = pay.created_at,
): AfterClose {
  const drawer = drawerOf(pay, known, weekdays);
  return {
    kind: 'paid',
    at,
    order_id: order.id,
    folio: order.folio,
    payment_id: pay.id,
    line_id: null,
    amount: pay.amount,
    shift_id: pay.shift_id,
    drawer_shift_id: known.has(drawer) ? drawer : null,
  };
}

function plainRow(
  kind: AfterCloseKind,
  at: string,
  order: Order,
  more: { line_id?: string; payment_id?: string; amount?: Centavos } = {},
): AfterClose {
  return {
    kind,
    at,
    order_id: order.id,
    folio: order.folio,
    payment_id: more.payment_id ?? null,
    line_id: more.line_id ?? null,
    amount: more.amount ?? (0 as Centavos),
    shift_id: null,
    drawer_shift_id: null,
  };
}

function sortRows(rows: AfterClose[]): AfterClose[] {
  return rows.sort(
    (a, b) =>
      ms(a.at) - ms(b.at) ||
      byText(a.order_id, b.order_id) ||
      byText(a.kind, b.kind) ||
      byText(String(a.payment_id ?? a.line_id), String(b.payment_id ?? b.line_id)),
  );
}

/**
 * The payments in the shift's money that name another shift: taken into an earlier shift of
 * its register after that one's close, by `at`. Never a payment in review (`review`).
 */
export function paidIntoClosed(
  shift: Shift,
  taken: readonly Order[],
  known: Shifts,
  weekdays: readonly number[],
  review: ReadonlySet<string>,
): { all: AfterClose[]; kept: AfterClose[] } {
  const found = taken.flatMap((o) =>
    (o.payments ?? [])
      .filter(
        (p) => !review.has(p.id) && p.shift_id !== shift.id && isCounted(shift, p, known, weekdays),
      )
      .map((p) => paidRow(o, p, known, weekdays)),
  );
  const all = sortRows(found);
  return {
    all,
    kept: keepRanked(
      all,
      all.map((c) => [-BigInt(c.amount ?? 0)]),
    ),
  };
}

/** A payment is refunded in a shift's list when it is its drawer's, or was given back before. */
function refundListedBy(
  shift: Shift,
  pay: Payment,
  known: Shifts,
  weekdays: readonly number[],
): boolean {
  const drawer = drawerOf(pay, known, weekdays);
  if (drawer === shift.id) return true;
  const later = known.get(drawer);
  return (
    pay.shift_id === shift.id &&
    pay.reversal != null &&
    later !== undefined &&
    ms(pay.reversal.at) < ms(later.opened_at)
  );
}

/**
 * What changed after the shift's close, by `at` (#377): the first close, reopens, cancels and
 * kitchen voids of the orders whose sale is the shift's, and the payments taken or reversed
 * after it. Nothing while the shift is open.
 */
export function afterClose(
  shift: Shift,
  sold: readonly Order[],
  taken: readonly Order[],
  known: Shifts,
  weekdays: readonly number[],
  review: ReadonlySet<string>,
): AfterClose[] {
  if (shift.close == null) return [];
  const closed = ms(shift.close.at, -Infinity); // an unreadable close: every change is after it
  const found: AfterClose[] = [];
  for (const o of sold) {
    for (const e of o.events ?? []) {
      if ((e.kind === 'reopened' || e.kind === 'cancelled') && ms(e.at) > closed) {
        found.push(plainRow(e.kind, e.at, o));
      }
    }
    const ended = firstEndOf(o);
    if (ended !== null && ended.kind === 'closed' && ms(ended.at) > closed) {
      found.push(plainRow('closed', ended.at, o));
    }
    for (const l of o.lines ?? []) {
      if (l.void != null && countsAsVoid(o, l) && ms(l.void.at) > closed) {
        found.push(plainRow('voided', l.void.at, o, { line_id: l.id, amount: voidedGross(o, l) }));
      }
    }
  }
  const mine = new Set(sold.map((o) => o.id));
  const both = new Map<string, Order>();
  for (const o of [...sold, ...taken]) both.set(o.id, o);
  for (const o of both.values()) {
    // #1829: a whole change's new payment is dated the one it replaced, but was taken when its
    // reversal was made: after the close, it is listed as paid then
    const swapped = new Map(
      [...changedPayments(o).entries()].flatMap(([oldId, next]) => {
        const back = (o.payments ?? []).find((p) => p.id === oldId)?.reversal;
        return back == null ? [] : [[next.id, back.at] as const];
      }),
    );
    for (const pay of o.payments ?? []) {
      if (review.has(pay.id)) continue; // no money, so no "paid" or "refunded" row
      const taken = swapped.get(pay.id) ?? pay.created_at;
      if (ms(taken) > closed && (pay.shift_id === shift.id || mine.has(o.id))) {
        found.push(paidRow(o, pay, known, weekdays, taken));
      }
      if (
        pay.reversal != null &&
        ms(pay.reversal.at) > closed &&
        refundListedBy(shift, pay, known, weekdays)
      ) {
        found.push(
          plainRow('refunded', pay.reversal.at, o, { payment_id: pay.id, amount: pay.amount }),
        );
      }
    }
  }
  return sortRows(found);
}

/**
 * How much of the counted cash each row touches (`_counted_cash`, #384): a refund of a cash
 * payment in the drawer's money, and a cancel, reopen or kitchen void of an order with such
 * payments (its latest row of each kind only, #418). Null for the rest.
 */
function countedCash(
  rows: readonly AfterClose[],
  taken: readonly Order[],
  payments: readonly Payment[],
): (bigint | null)[] {
  // exact, not capped: the server's integers have no cap here, and a rank must tell two apart
  const cash = new Map(
    payments
      .filter((p) => p.method === 'cash' && !atTable(p)) // #1449: never in the counted drawer
      .map((p) => [p.id, BigInt(p.amount) + BigInt(p.tip ?? 0)]),
  );
  const ofOrder = new Map(
    taken.map((o) => [
      o.id,
      (o.payments ?? []).reduce((sum, p) => sum + (cash.get(p.id) ?? 0n), 0n),
    ]),
  );
  const latest = new Map<string, number>();
  for (const [i, c] of rows.entries()) {
    if (!ABOUT_AN_ORDER.has(c.kind)) continue;
    const key = `${c.order_id}|${c.kind}`;
    const at = latest.get(key);
    if (at === undefined || ms(rows[at]?.at ?? '') <= ms(c.at)) latest.set(key, i);
  }
  return rows.map((c, i) => {
    if (c.kind === 'refunded')
      return c.payment_id == null ? null : (cash.get(c.payment_id) ?? null);
    const own = ofOrder.get(c.order_id) ?? 0n;
    if (ABOUT_AN_ORDER.has(c.kind) && latest.get(`${c.order_id}|${c.kind}`) === i && own > 0n) {
      return own;
    }
    return null;
  });
}

/** The rank of each row (`_turns`): the rows touching the counted cash first, the kinds taking turns. */
function turns(rows: readonly AfterClose[], cash: readonly (bigint | null)[]): bigint[][] {
  const size = (i: number): bigint => cash[i] ?? BigInt(rows[i]?.amount ?? 0);
  const ranks: bigint[][] = rows.map(() => [0n, 0n, 0n]);
  for (const first of [true, false]) {
    for (const [kind, turn] of Object.entries(KIND_TURN) as [AfterCloseKind, number][]) {
      const mine = rows
        .map((c, i) => ({ c, i }))
        .filter(({ c, i }) => c.kind === kind && (cash[i] !== null) === first)
        .map(({ i }) => i)
        .sort((a, b) => {
          const [x, y] = [size(a), size(b)];
          return x === y ? a - b : x > y ? -1 : 1;
        });
      for (const [place, i] of mine.entries()) {
        ranks[i] = [first ? 0n : 1n, BigInt(place), BigInt(turn)];
      }
    }
  }
  return ranks;
}

/** At most `LIST_MAX` of the changes after the close: the ones touching the counted cash first. */
export function keptAfterClose(
  rows: readonly AfterClose[],
  taken: readonly Order[],
  payments: readonly Payment[],
): AfterClose[] {
  return keepRanked(rows, turns(rows, countedCash(rows, taken, payments)));
}
