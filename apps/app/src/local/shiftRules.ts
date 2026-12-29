import type {
  CashMovement,
  Centavos,
  DishRefund,
  Order,
  OrderEvent,
  Payment,
  Shift,
  ShiftClose,
} from '@tamal/api-client';
import { cappedSum, negateCentavos, sumCentavos } from '@tamal/money';
import { drawerChangeFixed } from './changeFix';
import { standingRefunds } from './dishRefund';
import { usdMoves } from './dollars';
import {
  atTable,
  crossStands,
  givenBack,
  handInWorth,
  isCrossReceipt,
  type TableCash,
  tableCash,
} from './handIn';
import { releasedToNothing } from './release';
import { chainFixes, uncountedCorrections } from './uncountedCorrections';

/**
 * The rules that decide what a shift's corte counts, as the server has them
 * (`tamal_pos_core.shifts`, `.sale_shift`, `.shift_report`; contract 03 section 5.5). Pure
 * functions of the documents; `shiftReport.vectors.test.ts` proves them on the cases the server
 * works out (`packages/api-contracts/vectors/shift_report.json`).
 *
 * Instants are compared in milliseconds: a document with finer clocks than that is not told apart.
 */

const ZERO = 0 as Centavos;
const DAY_MS = 86_400_000;
/** Open days after a closed shift's business date that the register's next drawer may be. */
const NEXT_DRAWER_DAYS = 2;
const NEXT_DRAWER_REACH = 7 * NEXT_DRAWER_DAYS;

/**
 * An instant in milliseconds with the microseconds the server keeps (`...40.000400-06:00` is 0.4
 * ms past the second): `Date.parse` drops them, and the server compares them (#966). Only
 * the three digits after the millisecond count: the server cuts a time at the microsecond. NaN
 * when the text is no time. (A double keeps the microsecond up to about the year 2248; a push
 * holds instants from the year 2200 on at 2199-12-31, `tamal_pos_core.calendar`, #1009.)
 */
export const instantMs = (iso: string): number => {
  const read = Date.parse(iso);
  if (Number.isNaN(read)) return read;
  const finer = /^[^.]*\.\d{3}(\d{1,3})/.exec(iso)?.[1];
  return finer === undefined ? read : read + Number(`0.${finer}`);
};

/**
 * `instantMs` for a rule: a time that cannot be read is "late" (`unreadable`, by default after
 * every time), never NaN, so a row is in the money and in the lists by one reading (#989).
 */
export const readMs = (iso: string, unreadable = Infinity): number => {
  const read = instantMs(iso);
  return Number.isNaN(read) ? unreadable : read;
};
const ms = readMs;
/** A close that cannot be read is no time any change is before: every change is after it. */
const closeMs = (iso: string): number => readMs(iso, -Infinity);
const dayOf = (date: string): number => Date.parse(`${date}T00:00:00Z`);

type Key = readonly (number | string | boolean)[];

function compareKeys(a: Key, b: Key): number {
  for (const [i, x] of a.entries()) {
    const y = b[i];
    if (y === undefined) continue;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

/** The smallest by a key (a tuple compared left to right), like Python's `min(..., key=...)`. */
function minBy<T>(items: readonly T[], key: (item: T) => Key): T | undefined {
  let best: T | undefined;
  for (const item of items) {
    if (best === undefined || compareKeys(key(item), key(best)) < 0) best = item;
  }
  return best;
}

function maxBy<T>(items: readonly T[], key: (item: T) => Key): T | undefined {
  let best: T | undefined;
  for (const item of items) {
    if (best === undefined || compareKeys(key(item), key(best)) > 0) best = item;
  }
  return best;
}

/** The opening float that stands: a person's resolution, else the shift's. */
export function standingFloat(shift: Shift): Centavos {
  return shift.resolution == null ? shift.opening_float : shift.resolution.opening_float;
}

/**
 * The count that stands: a resolution's; else, while the shift is held (`sync_conflict`), the
 * kept close's; else the standing recount's, or the close's. Null: still open.
 */
export function standingCount(shift: Shift): Centavos | null {
  const resolution = shift.resolution;
  if (resolution != null && resolution.counted_cash !== null) return resolution.counted_cash;
  return standingClose(shift)?.counted_cash ?? null;
}

/** A shift the server holds for a manager to review (`sync_conflict`). */
export function isHeld(shift: Pick<Shift, 'flags'> | null): boolean {
  return (shift?.flags ?? []).includes('sync_conflict');
}

/** The close that stands, without a resolution: the kept one while held, else the recount's. */
export function standingClose(shift: Shift): ShiftClose | null {
  if (shift.close == null) return null;
  const held = (shift.flags ?? []).includes('sync_conflict');
  return (held ? null : shift.recount?.close) ?? shift.close;
}

/**
 * Who may count a closed shift's drawer again (contract 03 section 5.1 rule 6): the person who
 * closed it, with `pos.shift`, or one who may reopen (`pos.reopen`).
 */
export function mayRecount(
  shift: Pick<Shift, 'close'>,
  staffId: string,
  permissions: readonly string[],
): boolean {
  if (shift.close == null) return false;
  if (permissions.includes('pos.reopen')) return true;
  return shift.close.by === staffId && permissions.includes('pos.shift');
}

/**
 * The cash a closed shift was counted against: the expected cash of the close that stands, which
 * the device summed when it closed, moved by the float that stands now less the float that sum
 * was from (`close.opening_float`, contract v0.43). Null: still open.
 */
export function countedAgainst(shift: Shift): Centavos | null {
  const close = standingClose(shift);
  if (close === null) return null;
  return cappedSum([
    close.expected_cash,
    standingFloat(shift),
    negateCentavos(close.opening_float ?? floatBeforeV043(shift)),
  ]);
}

/**
 * A close from before v0.43 does not say its float: a float cleared while the shift was open
 * (`counted_cash` null) is taken as pulled before the close, so already in its sum; one cleared
 * with a count as cleared after it, so the sum is from the shift's own float.
 */
function floatBeforeV043(shift: Shift): Centavos {
  return shift.resolution?.counted_cash == null ? standingFloat(shift) : shift.opening_float;
}

/**
 * The cash (amount and tip) taken into a closed shift's drawer after the close that stands, and
 * still live (#1028). A recount is counted against `countedAgainst` plus this, as the server's sum
 * is (contract 03 section 5.1 rule 6): the close that stands already has what was taken before it,
 * so a second recount adds only what came after the first. `taken` are the orders with a payment
 * in the shift's name or drawer (`ordersTaken`). Throws `MoneyError` past the money cap.
 */
export function cashAfterClose(
  shift: Shift,
  taken: readonly Order[],
  known: Shifts,
  closedWeekdays: readonly number[],
): { cash: Centavos; until: number } {
  const close = standingClose(shift);
  if (close === null) return { cash: ZERO, until: Number.NEGATIVE_INFINITY };
  const after = closeMs(close.at);
  const late = countedPayments(shift, taken, known, closedWeekdays).filter(
    (p) => p.method === 'cash' && !atTable(p) && ms(p.created_at) > after,
  );
  return {
    cash: sumCentavos(late.flatMap((p) => [p.amount, p.tip ?? ZERO])),
    // The recount is stamped no earlier than the newest of them, so the next one is after all
    // of them and does not add them again (the server reads a payment stamped up to a close's
    // `at` as taken by it).
    until: Math.max(Number.NEGATIVE_INFINITY, ...late.map((p) => ms(p.created_at))),
  };
}

/**
 * The newest instant of a payment in the shift's money: a close is stamped no earlier than it,
 * so the payments its sum has (a waiter tablet's clock may run ahead of this one) are taken by
 * the close, as the server reads them, and a recount never counts them as "after" it (#1028).
 */
export function latestCounted(
  shift: Shift,
  taken: readonly Order[],
  known: Shifts,
  closedWeekdays: readonly number[],
): number {
  return Math.max(
    Number.NEGATIVE_INFINITY,
    ...countedPayments(shift, taken, known, closedWeekdays).map((p) => ms(p.created_at)),
  );
}

/** Whether a shift of business date `nextOn` may be the next drawer of one closed on `closedOn`. */
function inDrawerReach(
  closedOn: string,
  nextOn: string,
  closedWeekdays: readonly number[],
): boolean {
  const gap = Math.round((dayOf(nextOn) - dayOf(closedOn)) / DAY_MS);
  if (gap < 0 || gap > NEXT_DRAWER_REACH) return false;
  let between = 0;
  for (let n = 1; n < gap; n += 1) {
    const weekday = new Date(dayOf(closedOn) + n * DAY_MS).getUTCDay() || 7; // ISO: Monday 1 to Sunday 7
    if (!closedWeekdays.includes(weekday)) between += 1;
  }
  return Math.min(gap, 1) + between <= NEXT_DRAWER_DAYS;
}

export type Shifts = ReadonlyMap<string, Shift>;

export function shiftsById(shifts: Iterable<Shift>): Map<string, Shift> {
  return new Map([...shifts].map((s) => [s.id, s]));
}

/**
 * The shift whose drawer holds a payment's money: the one it names, unless it was taken after
 * that shift's close; then the shift of the same register opened next and open then, else the
 * first one opened after, else still the closed shift.
 */
export function drawerOf(
  payment: Payment,
  known: Shifts,
  closedWeekdays: readonly number[],
): string {
  return drawerAt(payment.shift_id, payment.created_at, known, closedWeekdays);
}

/** #1679: `drawerOf`'s rule for money that names `shiftId` at `at` (a dish refund's). */
export function drawerAt(
  shiftId: string,
  at: string,
  known: Shifts,
  closedWeekdays: readonly number[],
): string {
  const named = known.get(shiftId);
  const when = ms(at);
  if (named?.close == null || when <= closeMs(named.close.at)) {
    return shiftId;
  }
  const reach = [...known.values()].filter(
    (s) =>
      s.location_id === named.location_id &&
      s.device_id === named.device_id &&
      inDrawerReach(named.business_date, s.business_date, closedWeekdays),
  );
  const then = reach.filter(
    (s) => ms(s.opened_at) <= when && (s.close == null || when <= closeMs(s.close.at)),
  );
  if (then.length > 0) {
    const latest = Math.max(...then.map((s) => ms(s.opened_at)));
    return lowestId(then.filter((s) => ms(s.opened_at) === latest)) ?? named.id;
  }
  const after = reach.filter((s) => ms(s.opened_at) > when);
  if (after.length === 0) return named.id;
  const first = Math.min(...after.map((s) => ms(s.opened_at)));
  return lowestId(after.filter((s) => ms(s.opened_at) === first)) ?? named.id;
}

function lowestId(shifts: readonly Shift[]): string | undefined {
  return minBy(shifts, (s) => [s.id])?.id;
}

/**
 * Whether a payment is in the shift's money: its drawer is the shift's, and it is live, or it
 * was taken by the shift's close and reversed after it (so a refund after the count stays in
 * what the cashier counted).
 */
export function isCounted(
  shift: Shift,
  payment: Payment,
  known: Shifts,
  closedWeekdays: readonly number[],
): boolean {
  if (drawerOf(payment, known, closedWeekdays) !== shift.id) return false;
  if (payment.reversal == null) return true;
  const close = shift.close;
  return (
    close != null &&
    ms(payment.created_at) <= closeMs(close.at) &&
    closeMs(close.at) < ms(payment.reversal.at)
  );
}

export function countedPayments(
  shift: Shift,
  orders: readonly Order[],
  known: Shifts,
  closedWeekdays: readonly number[],
): Payment[] {
  return orders.flatMap((order) =>
    (order.payments ?? []).filter((p) => isCounted(shift, p, known, closedWeekdays)),
  );
}

/**
 * #1475, #1485: the payments whose drawer is the shift's that were reversed out of its money (not
 * counted): a waiter's cash at the table among them may have been paid back from this drawer
 * (`tableCash`). The server's `reversed_out_of`.
 */
export function reversedOutOf(
  shift: Shift,
  orders: readonly Order[],
  known: Shifts,
  closedWeekdays: readonly number[],
): Payment[] {
  return orders.flatMap((order) =>
    (order.payments ?? []).filter(
      (p) =>
        p.reversal != null &&
        drawerOf(p, known, closedWeekdays) === shift.id &&
        !isCounted(shift, p, known, closedWeekdays),
    ),
  );
}

/**
 * #1824 (proposed, "revertido-no-se-entrega"): by waiter, what this drawer gives back of her cash
 * at the table of another open shift's money that its standing receipts of her cash there received
 * (`isCrossReceipt`, `crossStands`, #1511, naming her and that shift) and that was reversed out of
 * that shift's money since (its drawer is the shift the receipt names). Out of its expected cash
 * and on its corte (`HandIn.reverted`). Each payment at its worth; one reversed after its drawer's
 * close, or after this shift's close, stays in what that close counted. Never more than what those
 * receipts (with their corrections) took in from her of that shift (security review round 1), so a
 * short or second hand-in cannot make the drawer give back cash it never held. The server's
 * `shifts.reverted_received_here`. (It replaces #1489's `refundsPaidBy`.)
 */
export function revertedReceivedHere(
  shift: Shift,
  orders: readonly Order[],
  movements: readonly CashMovement[],
  known: Shifts,
  closedWeekdays: readonly number[],
): Map<string, number> {
  const all = new Map(known).set(shift.id, shift);
  const listed = movements.filter((m) => m.shift_id === shift.id);
  // standing corrections only, as `tableCash` reads what these receipts took in (#1524); security
  // review round 4: through their chain, and never above what the drawer's expected cash counts
  // they took in (every correction of its own, a held one too: `everything`)
  const fixes = chainFixes(listed, crossStands);
  const everything = chainFixes(listed);
  // `${named shift} ${waiter}` -> the receipts, and the payments they cover
  const held = new Map<string, CashMovement[]>();
  const covers = new Map<string, Set<string>>();
  for (const m of listed) {
    if (!isCrossReceipt(m) || !crossStands(m)) continue;
    const key = `${m.from_shift_id} ${m.from_staff_id}`;
    held.set(key, [...(held.get(key) ?? []), m]);
    const set = covers.get(key) ?? new Set<string>();
    for (const id of m.covers_payment_ids ?? []) set.add(id);
    covers.set(key, set);
  }
  // `${named shift} ${waiter}` -> her reversed payments these receipts name, and her live ones
  const gone = new Map<string, { who: string; pays: Map<string, Payment> }>();
  const live = new Map<string, Map<string, number>>();
  const close = shift.close;
  for (const order of orders) {
    for (const p of order.payments ?? []) {
      if (!atTable(p)) continue;
      const drawer = all.get(drawerOf(p, all, closedWeekdays));
      if (drawer === undefined || drawer.id === shift.id) continue;
      const key = `${drawer.id} ${p.created_by}`;
      if (!(covers.get(key)?.has(p.id) ?? false)) continue;
      if (p.reversal == null || isCounted(drawer, p, all, closedWeekdays)) {
        live.set(key, (live.get(key) ?? new Map<string, number>()).set(p.id, handInWorth(p)));
        continue;
      }
      // TODO: #1832 decide who pays the guest back when this close counted the cash and the shift
      // it was charged in is still open (no drawer gives it back now)
      if (close != null && closeMs(close.at) < ms(p.reversal.at)) continue;
      const row = gone.get(key) ?? { who: p.created_by, pays: new Map<string, Payment>() };
      gone.set(key, { who: row.who, pays: row.pays.set(p.id, p) });
    }
  }
  const back = new Map<string, number>();
  const sorted = [...gone].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [key, { who, pays }] of sorted) {
    // reviews rounds 1 to 3: only what its receipts made before the reversal took in of those
    // payments, after the live ones they name (`givenBack`, as `tableCash` reads it)
    const receipts = held.get(key) ?? [];
    const mine = live.get(key) ?? new Map<string, number>();
    const given = Math.min(
      givenBack(receipts, pays, mine, fixes),
      givenBack(receipts, pays, mine, everything),
    );
    if (given > 0) back.set(who, (back.get(who) ?? 0) + given);
  }
  return back;
}

/**
 * #1679 (proposed): the dish refunds of the shift's location's `orders` whose drawer is `shift`'s
 * (`drawerAt` of the refund's `shift_id` and `at`), by (`at`, event id). One whose payment is not
 * on its order pays from no drawer. The server's `dish_refunds_of`.
 */
export function dishRefundsOf(
  shift: Shift,
  orders: readonly Order[],
  known: Shifts,
  closedWeekdays: readonly number[],
): DishRefund[] {
  const all = new Map(known).set(shift.id, shift);
  const rows: DishRefund[] = [];
  for (const order of orders) {
    if (order.location_id !== shift.location_id) continue;
    const methods = new Map((order.payments ?? []).map((p) => [p.id, p.method]));
    for (const r of standingRefunds(order)) {
      const method = methods.get(r.data.payment_id);
      if (method === undefined) continue;
      if (drawerAt(r.data.shift_id, r.event.at, all, closedWeekdays) !== shift.id) continue;
      rows.push({
        order_id: order.id,
        folio: order.folio,
        event_id: r.event.id,
        payment_id: r.data.payment_id,
        method,
        amount: r.data.amount as Centavos,
        tip: r.data.tip as Centavos,
        authorized_by: r.event.authorized_by ?? null,
        at: r.event.at,
        over: r.over,
        // #1689: the server's mark: no proof of this refund's money, or no manager with pos.void
        unverified: r.event.unproven === true,
      });
    }
  }
  return rows.sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.event_id < b.event_id ? -1 : 1),
  );
}

/** #1679: the cash (amount and tip) the shift's drawer gave back for refunded dishes. */
function dishRefundCash(
  shift: Shift,
  orders: readonly Order[],
  known: Shifts,
  closedWeekdays: readonly number[],
): Centavos[] {
  return dishRefundsOf(shift, orders, known, closedWeekdays)
    .filter((r) => r.method === 'cash')
    .map((r) => (r.amount + r.tip) as Centavos);
}

/** `tableCash` of the shift from its orders (`inMoney`: when the caller leaves some out). */
export function tableCashOf(
  shift: Shift,
  taken: readonly Order[],
  movements: readonly CashMovement[],
  known: Shifts,
  closedWeekdays: readonly number[],
  inMoney?: readonly Payment[],
): TableCash {
  const out = reversedOutOf(shift, taken, known, closedWeekdays);
  return tableCash(
    shift,
    inMoney ?? countedPayments(shift, taken, known, closedWeekdays),
    out,
    movements,
  );
}

/** The orders with a payment in the shift's name or in its drawer. */
export function ordersTaken(
  shift: Shift,
  orders: readonly Order[],
  known: Shifts,
  closedWeekdays: readonly number[],
): Order[] {
  return orders.filter((order) =>
    (order.payments ?? []).some(
      (p) => p.shift_id === shift.id || drawerOf(p, known, closedWeekdays) === shift.id,
    ),
  );
}

/**
 * What a movement does to the drawer: in is plus, out and withdrawal minus, a correction as typed,
 * and (#1502) a write-off of a closed corte's cash nothing: it is in no drawer. #1576: a payout
 * of a waiter's card tips (`tip_payout`) is cash out, whatever its flags.
 */
export function movementEffect(movement: Pick<CashMovement, 'kind' | 'amount'>): Centavos {
  if (movement.kind === 'write_off') return 0 as Centavos;
  if (movement.kind === 'cash_in' || movement.kind === 'correction') return movement.amount;
  return negateCentavos(movement.amount);
}

/**
 * What should be in the drawer: the float, the counted cash with its tips, and the movements.
 * A sum outside the contract's limit throws (`MoneyError`), so a close never saves it as a fact
 * (#970); only the corte, which just shows it, asks for `capped` (it stops at the cap, like the
 * server's report). `taken`: the location's orders (#1824: another open shift's waiter's cash this
 * drawer received and gives back is on an order `ordersTaken` leaves out); others are ignored.
 */
export function expectedCashOf(
  shift: Shift,
  taken: readonly Order[],
  movements: readonly CashMovement[],
  known: Shifts,
  closedWeekdays: readonly number[],
  capped = false,
): Centavos {
  // #1449: cash a waiter took at the table is in the count only once the cashier received it
  // (a `cash_in` among the movements)
  const counted = countedPayments(shift, taken, known, closedWeekdays);
  const cash = counted.filter((p) => p.method === 'cash' && !atTable(p));
  const out = reversedOutOf(shift, taken, known, closedWeekdays);
  const all = new Map(known).set(shift.id, shift);
  // #1758 (proposed, "pago-sin-corregir"): a correction of a tip payout changes nothing; #1760
  // ("corrige-su-cajon"): nor one that corrects no movement of this drawer
  const own = movements.filter((m) => m.shift_id === shift.id);
  const fixes = uncountedCorrections(own);
  return (capped ? cappedSum : sumCentavos)([
    standingFloat(shift),
    ...cash.flatMap((p) => [p.amount, p.tip ?? ZERO]),
    // #1810 (proposed, "corregir-cambio"): the change its cashier really gave on those payments
    drawerChangeFixed(taken, new Set(counted.map((p) => p.id))) as Centavos,
    ...own.filter((m) => !fixes.has(m.id)).map(movementEffect),
    // a waiter's cash that left the drawer again: a refund of cash it received (#1475, #1824)
    tableCash(shift, counted, out, movements).takenBack,
    // #1824: another open shift's waiter's cash this drawer received, reversed since (`taken`
    // holds every order); #1576: the sale cash it held, never her tip (`handInWorth`)
    ...[...revertedReceivedHere(shift, taken, movements, all, closedWeekdays).values()].map((v) =>
      negateCentavos(v as Centavos),
    ),
    // #1679 (proposed): a dish refunded in cash from this drawer, with any tip given back
    ...dishRefundCash(shift, taken, known, closedWeekdays).map(negateCentavos),
    // TM-2105 (proposed): the guest's dollars are no pesos (`usdMoves`)
    shiftUsdMoves(shift, counted, taken, movements, all).pesos as Centavos,
  ]);
}

/**
 * TM-2105 (proposed): the US cents that should be in the drawer (contract section 5): the
 * dollars of its counted dollar payments taken at the drawer, and of those a waiter took at the
 * table once a standing receipt of this drawer from her names them (`usdMoves`). The arguments
 * are `expectedCashOf`'s; the server's `expected_usd_of`.
 */
export function expectedUsdOf(
  shift: Shift,
  taken: readonly Order[],
  movements: readonly CashMovement[],
  known: Shifts,
  closedWeekdays: readonly number[],
): number {
  const counted = countedPayments(shift, taken, known, closedWeekdays);
  return shiftUsdMoves(shift, counted, taken, movements, new Map(known).set(shift.id, shift)).usd;
}

/** `usdMoves` of the shift, with the location's shifts held (a closed one may have left dollars). */
function shiftUsdMoves(
  shift: Shift,
  counted: readonly Payment[],
  taken: readonly Order[],
  movements: readonly CashMovement[],
  all: Shifts,
) {
  return usdMoves(shift.id, shift.close?.at ?? null, counted, taken, movements, [...all.values()]);
}

/**
 * TM-2105 (proposed): the US cents counted by the close that stands: while held the kept close,
 * else the standing recount's, and a recount with no dollar count keeps the close's. Null: open,
 * or no dollar count. The server's `standing_usd_count`.
 */
export function standingUsdCount(shift: Shift): number | null {
  if (shift.close == null) return null;
  const recount = isHeld(shift) ? null : (shift.recount?.close ?? null);
  return recount?.counted_usd ?? shift.close.counted_usd ?? null;
}

/**
 * TM-2105 (proposed): `counted - expected` in US cents. Null while open; a close with no dollar
 * count counts 0 when dollars were expected, else has none. The server's `_usd_difference`.
 */
export function usdDifference(
  shift: Shift,
  counted: number | null,
  expected: number,
): number | null {
  if (shift.close == null) return null;
  if (counted === null) return expected > 0 ? -expected : null;
  return cappedSum([counted as Centavos, negateCentavos(expected as Centavos)]);
}

// Which shift a sale counts in ----------------------------------------------------------------

const NO_PAYMENT_MS = DAY_MS;

interface End {
  at: number;
  deviceId: string;
  kind: 'closed' | 'cancelled';
}

function firstEnd(order: Order): End | null {
  const ends = (order.events ?? []).filter((e) => e.kind === 'closed' || e.kind === 'cancelled');
  const first = minBy(ends, (e: OrderEvent) => [ms(e.at), e.id]);
  if (first !== undefined) {
    return { at: ms(first.at), deviceId: first.device_id, kind: first.kind as End['kind'] };
  }
  if (order.status === 'closed' && order.closed_at != null) {
    return { at: ms(order.closed_at), deviceId: order.device_id, kind: 'closed' };
  }
  if (order.status === 'cancelled' && order.cancelled_at != null) {
    return { at: ms(order.cancelled_at), deviceId: order.device_id, kind: 'cancelled' };
  }
  return null;
}

/** When the order first ended, as the document writes it, and how (server: `first_end_of`). */
export function firstEndOf(order: Order): { at: string; kind: 'closed' | 'cancelled' } | null {
  const ends = (order.events ?? []).filter((e) => e.kind === 'closed' || e.kind === 'cancelled');
  const first = minBy(ends, (e: OrderEvent) => [ms(e.at), e.id]);
  if (first !== undefined) return { at: first.at, kind: first.kind as 'closed' | 'cancelled' };
  if (order.status === 'closed' && order.closed_at != null) {
    return { at: order.closed_at, kind: 'closed' };
  }
  if (order.status === 'cancelled' && order.cancelled_at != null) {
    return { at: order.cancelled_at, kind: 'cancelled' };
  }
  return null;
}

/** The payment that closed the order when it first ended at `instant` (server: `_closing_payment`). */
function closingPayment(
  order: Order,
  payments: readonly Payment[],
  instant: number,
): Payment | undefined {
  let taken = payments.filter((p) => ms(p.created_at) <= instant);
  if (taken.length === 0) {
    const reopens = (order.events ?? []).filter((e) => e.kind === 'reopened').map((e) => ms(e.at));
    const later = reopens.filter((t) => t > instant);
    const until = reopens.length === 0 ? null : later.length === 0 ? instant : Math.min(...later);
    taken = payments.filter((p) => until === null || ms(p.created_at) < until);
  }
  if (taken.length === 0) return undefined;
  const live = taken.filter((p) => p.reversal == null || ms(p.reversal.at) > instant);
  return maxBy(live.length > 0 ? live : taken, (p) => [ms(p.created_at), p.id]);
}

/**
 * The shift an order's sale counts in, decided when the order first ended: the shift of its
 * closing payment, else the shift open then (the one opened on the device that ended it, else
 * of the order's business date, else the first opened). Null: it never ended, or no such shift.
 */
export function saleShiftId(order: Order, shifts: readonly Shift[]): string | null {
  const here = shifts.filter((s) => s.location_id === order.location_id);
  const ended = firstEnd(order);
  if (ended === null) return null;
  const known = new Set(here.map((s) => s.id));
  const paid = (order.payments ?? []).filter((p) => known.has(p.shift_id));
  const closing = closingPayment(order, paid, ended.at);
  if (closing !== undefined) return closing.shift_id;
  const openThen = here.filter(
    (s) =>
      Math.abs(dayOf(s.business_date) - dayOf(order.business_date)) <= NO_PAYMENT_MS &&
      ms(s.opened_at) <= ended.at &&
      (s.close == null || ended.at <= closeMs(s.close.at)),
  );
  const pick = minBy(openThen, (s) => [
    s.device_id !== ended.deviceId,
    s.business_date !== order.business_date,
    ms(s.opened_at),
    s.id,
  ]);
  return pick?.id ?? null;
}

/**
 * False for an order merged into another with no line that counts and no live payment: it stays
 * only for its voids. (The server also drops one a person cleared; a tablet knows no clearance.)
 * Nor is a table released with nothing on it (#1922, proposed; `releasedToNothing`).
 */
export function countsAsTicket(order: Order): boolean {
  if (releasedToNothing(order)) return false;
  if (order.merged_into_order_id == null) return true;
  const lines = (order.lines ?? []).some((l) => l.void == null && l.superseded_by == null);
  const paid = (order.payments ?? []).some((p) => p.reversal == null);
  return lines || paid;
}
