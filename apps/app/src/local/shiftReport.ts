import type {
  CashMovement,
  Centavos,
  CourtesyItem,
  DecimalString,
  HandIn,
  Location,
  Order,
  Payment,
  PaymentMethod,
  QrInReview,
  Shift,
  ShiftReport,
} from '@tamal/api-client';
import { cappedSum, courtesyUnitsOf, discountAmount, negateCentavos } from '@tamal/money';
import { composeTicket, previewProfile, ticketToText } from '@tamal/escpos';
import { recountPeople, type TicketContext, shiftReportTicket } from '@tamal/tickets';
import type { LocalDb } from '../db/types';
import { changeFixedSum, changeFixRows, keptChangeFixes } from './changeFix';
import { deliveryAppTotals } from './corteApps';
import { offMenuItems, peopleOf, remakeItems, reversedPayments, voidItems } from './corteDetail';
import { discountItems, reasonTotals } from './corteDiscounts';
import { withKeptOrders } from './corteKept';
import { keptOpenOrders, openOrdersOf, paidOnOpenOrders } from './corteOpenOrders';
import { keptOwingOrders, owingOrdersDue, owingOrdersOf } from './corteOwingOrders';
import { remakeTotals } from './corteRemakes';
import { keptWalkouts, walkoutItems } from './corteWalkouts';
import { saleTax, saleTotal } from './walkout';
import { kitchenVoids } from './corteVoids';
import { atTable, receivedAfterClose, type TableCash, writtenOffAfterClose } from './handIn';
import { readState } from './orderStore';
import { overDrawerCashOuts } from './overDrawer';
import { safeDropsOf, safeDropsOver } from './safeDrop';
import { readTicketContext } from './queries';
import { tipRefundedAt } from './dishRefund';
import {
  countedAgainst,
  dishRefundsOf,
  countedPayments,
  countsAsTicket,
  drawerOf,
  expectedCashOf,
  readMs,
  ordersTaken,
  revertedReceivedHere,
  saleShiftId,
  shiftsById,
  standingCount,
  standingFloat,
  tableCashOf,
} from './shiftRules';
import { afterClose, keptAfterClose, omittedOf, paidIntoClosed, strayPayments } from './shiftLists';
import { heldOrders, heldShifts } from './shiftStore';
import { owedRows, paidThenReversed, payoutSplit, tipsOwedByWaiter, tipsPaidOf } from './tipPayout';

/** The most waiters `tips_owed_by_waiter` lists (`SHIFT_REPORT_LIST_MAX`). */
const OWED_ROWS_MAX = 50;

/**
 * The corte of a shift as this tablet can work it out alone (contract 03 section 5.5, money
 * rule 14): the same `ShiftReport` the server computes from the same documents, so the cashier
 * can read or print it with no network. The server recomputes it when it syncs.
 *
 * Every number the server works out is worked out here by the same rules (`shiftRules.ts`),
 * proven on shared cases (`shiftReport.vectors.test.ts`): whose sale each order is, courtesies,
 * voids, cancelled and reopened orders, the money by method with its drawer, `paid_not_in_sales`
 * and `sales_paid_elsewhere`; since #832 also the long lists (`shiftLists.ts`): strays, what
 * changed after the close and what was paid into a closed shift. Not worked out here:
 * `moved_sales`, which needs the server's receipts (empty here; the server lists it).
 */

export interface LocalReportInput {
  shift: Shift;
  /** The location's shifts the tablet holds (the open ones and those its payments name). */
  shifts: readonly Shift[];
  /** The location's orders the tablet holds. */
  orders: readonly Order[];
  movements: readonly CashMovement[];
  names: Readonly<Record<string, string>>;
  locationName: string;
  /** `Location.closed_weekdays`, for the register's next drawer. */
  closedWeekdays?: readonly number[];
  /** #1632: `Location.waiters_collect`: only then are tips owed to waiters. */
  waitersCollect?: boolean;
  /**
   * #1632: other drawers' payouts that may pay this shift's tips (`movements` need not hold
   * them); the server reads them apart too.
   */
  tipPayouts?: readonly CashMovement[];
  /** #1930: the ids of the catalog's off-menu items (`MenuItem.off_menu`); none when left out. */
  offMenu?: ReadonlySet<string>;
}

// The order of `PaymentMethod` in the contract, as the server's report lists them.
const METHOD_ORDER: PaymentMethod[] = ['cash', 'card', 'transfer', 'voucher', 'other', 'qr'];
/** What the server prints for a person it does not know. */
const UNKNOWN_CASHIER = '?';
const ZERO = 0 as Centavos;

// #970: every sum stops at the money cap like the server's (a value at the cap reads "at least
// this much"); the corte never throws on payments that each fit and together do not.
export function localShiftReport(input: LocalReportInput): ShiftReport {
  const { shift } = input;
  const weekdays = input.closedWeekdays ?? [];
  const known = shiftsById([
    ...input.shifts.filter((s) => s.location_id === shift.location_id),
    shift,
  ]);
  const ours = input.orders.filter((o) => o.location_id === shift.location_id);
  const taken = ordersTaken(shift, ours, known, weekdays);
  const sales = ours.map((o) => saleShiftId(o, [...known.values()]));
  const sold = ours.filter((_, i) => sales[i] === shift.id);
  const tickets = sold.filter(countsAsTicket);
  const closed = tickets.filter((o) => o.status === 'closed');
  const inSales = new Set(closed.map((o) => o.id));
  const countedAll = countedPayments(shift, taken, known, weekdays);
  // #950: a `qr` payment of an order a device made one on is no money in hand: it is listed
  // apart, and every sum leaves it out (the server's `shift_report`, the same rules)
  const reviewIds = qrInReviewIds(ours);
  const payments = countedAll.filter((p) => !reviewIds.has(p.id));
  const inReview = qrInReview(taken, countedAll, reviewIds);
  const inReviewKept = keepBiggest(inReview, (r) => BigInt(r.amount) + BigInt(r.tip));
  const inMoney = new Set(payments.map((p) => p.id));
  const movements = input.movements
    .filter((m) => m.shift_id === shift.id)
    .sort((a, b) => readMs(a.created_at) - readMs(b.created_at) || (a.id < b.id ? -1 : 1));
  // #1539: a carried take-off whose take-off is on a bill sold in another shift counts there;
  // a bill no shift sells backs none (security round 1: its take-off would show nowhere)
  const voids = kitchenVoids(
    sold,
    ours.filter((_, i) => sales[i] != null),
  );
  // #1597 (proposed): the dishes remade on this shift's sales, like its voids
  const remakes = remakeTotals(sold);
  const byMethod = METHOD_ORDER.flatMap((method) => {
    const own = payments.filter((p) => p.method === method);
    if (own.length === 0) return [];
    return [
      {
        method,
        count: own.length,
        amount: cappedSum(own.map((p) => p.amount)),
        tips: cappedSum(own.map((p) => p.tip ?? ZERO)),
      },
    ];
  });
  // A closed shift keeps the cash it was counted against: a pull drops the orders of a closed
  // shift (`apply.ts` `pruneOrders`), some or all, so the device cannot sum them again. What
  // changed after the count is listed in `after_close`, not summed again. While the shift is open
  // the sum is the server's (`expectedCashOf`, the same rules, proven on the shared cases).
  const strays = strayPayments(shift, ours, known);
  const after = afterClose(shift, sold, taken, known, weekdays, reviewIds);
  const afterKept = keptAfterClose(after, taken, payments);
  const intoClosed = paidIntoClosed(shift, taken, known, weekdays, reviewIds);
  const expected =
    countedAgainst(shift) ??
    // #1511: with other shifts' receipts that name this one (`tableCash`); #1824: of every
    // order of the location, so another drawer's waiter's cash it received and gives back is in it
    expectedCashOf(shift, ours, input.movements, known, weekdays, true);
  // #1656 (proposed, "retiro-fuerte"): the drops to the safe, apart; how far below zero they left
  // the drawer (the same `expected` the corte prints as "Debía haber")
  const drops = safeDropsOf(shift.id, movements);
  const count = standingCount(shift);
  const people = new Set<string>([shift.opened_by, ...movements.map((m) => m.created_by)]);
  for (const m of movements) if (m.authorized_by != null) people.add(m.authorized_by);
  // #2063: whose cash a receipt, a write-off or a payout is
  for (const m of movements) if (m.from_staff_id != null) people.add(m.from_staff_id);
  if (shift.close != null) people.add(shift.close.by);
  for (const who of recountPeople(shift)) people.add(who); // #175: who counted again, who allowed it
  const hands = handIns(
    payments,
    // #1511: with the receipts of other open shifts that name this one (`isCrossReceipt`)
    tableCashOf(shift, taken, input.movements, known, weekdays, payments),
    receivedAfterClose(shift.id, input.movements), // #1487: later shifts' receipts naming it
    writtenOffAfterClose(shift.id, input.movements), // #1502: managers' write-offs naming it
    // #1824: other open shifts' waiters' cash this drawer received, reversed since
    revertedReceivedHere(shift, ours, input.movements, known, weekdays),
  );
  const handsKept = keepBiggest(hands, (h) => BigInt(h.amount) + BigInt(h.tips));
  for (const h of handsKept) people.add(h.staff_id);
  // #1592 (proposed, "pagada-sin-ganar"): this drawer's payments reversed after (or before) a
  // payout of any drawer paid their tip: paid, no longer earned, listed for a manager
  const reversedHere = taken.flatMap((o) =>
    (o.payments ?? []).filter(
      // #1679 (proposed): or whose tip a dish refund gave back
      (p) =>
        (p.reversal != null || tipRefundedAt(o, p.id) !== null) &&
        drawerOf(p, known, weekdays) === shift.id,
    ),
  );
  const unearned = paidThenReversed(reversedHere, ours, [
    ...input.movements,
    ...(input.tipPayouts ?? []),
  ]);
  const unearnedKept = keepBiggest(unearned, (r) => BigInt(r.tip));
  for (const r of unearnedKept) people.add(r.staff_id);
  // TM-2298 (proposed): what of the tips is owed to each waiter, the biggest first, named
  const owedBy =
    input.waitersCollect === true
      ? tipsOwedByWaiter(payments, ours, [...input.movements, ...(input.tipPayouts ?? [])])
      : new Map<string, Centavos[]>();
  const owed = owedRows(owedBy, OWED_ROWS_MAX);
  for (const r of owed.rows) people.add(r.staff_id);
  // TM-2298 (skeptic review round 1): what this drawer's payouts paid beyond the tips of its
  // money (another shift's, or reversed before this close), taken off under the tips. The
  // server's `paid_outside`.
  const paidBy = tipsPaidOf([...input.movements, ...(input.tipPayouts ?? [])], undefined, ours);
  const split = payoutSplit(
    movements.filter((m) => m.kind === 'tip_payout'),
    new Set(payments.map((p) => p.id)),
    new Map(ours.flatMap((o) => (o.payments ?? []).map((p) => [p.id, BigInt(p.tip ?? 0)]))),
    paidBy,
  );
  // #1679 (proposed, "devolver-platillo"): the dishes this drawer refunded on closed bills
  const refunds = dishRefundsOf(shift, ours, known, weekdays);
  // #1689 (proposed): a flagged row (`over`, `unverified`) is listed before any clean one, so
  // the cap never leaves out the one a manager must check (each sum is below 2^54); then the biggest
  const flaggedFirst = 1n << 60n;
  const refundsKept = keepBiggest(
    refunds,
    (r) =>
      (r.over === true || r.unverified === true ? flaggedFirst : 0n) +
      BigInt(r.amount) +
      BigInt(r.tip),
  );
  for (const r of refundsKept) if (r.authorized_by != null) people.add(r.authorized_by);
  // #1810 (proposed, "corregir-cambio"): the change corrections of this drawer's cash payments;
  // a marked one first, so the cap never leaves out the one a manager must check
  const fixes = changeFixRows(ours, inMoney);
  const fixesKept = keptChangeFixes(fixes);
  for (const f of fixesKept) {
    people.add(f.by);
    if (f.authorized_by != null) people.add(f.authorized_by);
  }
  // #1994 (proposed, "fuga-gerente"): the bills a guest left without paying: no sale
  const walkouts = walkoutItems(closed);
  const walkoutsKept = keptWalkouts(walkouts);
  for (const w of walkoutsKept) {
    people.add(w.waiter_id);
    if (w.authorized_by != null) people.add(w.authorized_by);
  }
  const courtesies = courtesyItems(closed);
  for (const r of inReviewKept) people.add(r.created_by);
  for (const c of courtesies.kept) {
    people.add(c.by);
    if (c.authorized_by != null) people.add(c.authorized_by);
  }
  // #1800 (proposed, "descuentos-en-corte"): each other discount, one row each, and by reason
  const discountsAll = discountItems(closed);
  const discountsKept = keepBiggest(discountsAll, (d) => BigInt(d.amount));
  for (const d of discountsKept) {
    people.add(d.by);
    if (d.authorized_by != null) people.add(d.authorized_by);
  }
  // #1686 (proposed, "corte-con-detalle"): each void, remake and reversed payment, one row each
  const voidsAll = voidItems(
    sold,
    ours.filter((_, i) => sales[i] != null),
  );
  const voidsKept = keepBiggest(voidsAll, (v) => BigInt(v.amount));
  const remakesAll = remakeItems(sold);
  const remakesKept = keepBiggest(remakesAll, (m) => BigInt(m.waste_cost ?? 0));
  const tipPaidTo = new Map(unearned.map((r) => [r.payment_id, r.staff_id]));
  const reversals = reversedPayments(reversedHere, taken, tipPaidTo);
  const reversalsKept = keepBiggest(reversals, (r) => BigInt(r.amount) + BigInt(r.tip));
  for (const who of peopleOf(voidsKept, remakesKept, reversalsKept)) people.add(who);
  // #1930 (proposed, "platillo-libre"): the dishes not on the menu the closed sales sold
  const offMenuAll = offMenuItems(closed, input.offMenu ?? new Set());
  // the payments in the money of orders whose sale is not a closed ticket of the shift
  const notInSales = new Map(
    taken
      .filter((o) => !inSales.has(o.id))
      .map((o) => [
        o.id,
        countedPayments(shift, [o], known, weekdays).filter((p) => !reviewIds.has(p.id)),
      ]),
  );
  const openRows = openOrdersOf(shift, ours); // #1822: the tables open at the cut
  const owingRows = owingOrdersOf(closed); // #2168: the closed bills that still owe
  const staff_names: Record<string, string> = {};
  for (const id of people) {
    const name = input.names[id];
    if (name !== undefined) staff_names[id] = name;
  }
  return {
    shift,
    location_name: input.locationName,
    cashier_name: input.names[shift.opened_by] ?? UNKNOWN_CASHIER,
    staff_names,
    orders_closed: closed.length,
    orders_cancelled: tickets.filter((o) => o.status === 'cancelled').length,
    orders_reopened: tickets.filter((o) => (o.reopen_count ?? 0) > 0).length,
    // #1994: less what a walkout left unpaid, and its share of IVA
    net_sales: cappedSum(closed.map(saleTotal)),
    tax: cappedSum(closed.map(saleTax)),
    tips: cappedSum(payments.map((p) => p.tip ?? ZERO)),
    discounts: cappedSum(closed.map((o) => o.totals.discount)),
    courtesies: cappedSum(courtesies.all.map((c) => c.amount)),
    courtesy_items: courtesies.kept,
    courtesy_items_omitted: courtesies.all.length - courtesies.kept.length,
    discount_items: discountsKept,
    discount_items_omitted: discountsAll.length - discountsKept.length,
    discount_reasons: reasonTotals(discountsAll),
    courtesy_reasons: reasonTotals(courtesies.all),
    voids_count: voids.count,
    voids_amount: voids.amount,
    remakes_count: remakes.count,
    remakes_cost: remakes.cost,
    remakes_without_cost: remakes.withoutCost,
    void_items: voidsKept,
    void_items_omitted: omittedOf(voidsAll),
    remake_items: remakesKept,
    remake_items_omitted: omittedOf(remakesAll),
    off_menu_items: offMenuAll.slice(0, LIST_MAX),
    off_menu_items_omitted: omittedOf(offMenuAll),
    reversed_payments_count: reversals.length,
    reversed_payments_amount: cappedSum(reversals.map((r) => r.amount)),
    reversed_payments: reversalsKept,
    reversed_payments_omitted: omittedOf(reversals),
    // #1632 (proposed): what this drawer paid out to waiters, and what of its tips is owed
    tips_paid_to_waiters: cappedSum(
      movements.filter((m) => m.kind === 'tip_payout').map((m) => m.amount),
    ),
    tips_owed_to_waiters: cappedSum([...owedBy.values()].flat()),
    tips_owed_by_waiter: owed.rows,
    tips_owed_by_waiter_omitted: owed.omitted,
    // TM-2298 (proposed): the cash tips waiters took at the table and keep (the hand-ins')
    tips_kept_by_waiters: cappedSum(payments.filter(atTable).map((p) => p.tip ?? ZERO)),
    tips_paid_outside: split.outside,
    tips_paid_unmatched: split.unmatched,
    tips_paid_reversed: cappedSum(unearned.map((r) => r.tip)),
    tips_paid_reversed_items: unearnedKept,
    tips_paid_reversed_omitted: unearned.length - unearnedKept.length,
    dish_refunds: cappedSum(refunds.map((r) => r.amount)),
    dish_refund_tips: cappedSum(refunds.map((r) => r.tip)),
    dish_refund_items: refundsKept,
    dish_refund_items_omitted: refunds.length - refundsKept.length,
    walkouts_count: walkouts.length,
    walkouts_amount: cappedSum(walkouts.map((w) => w.amount)),
    walkout_items: walkoutsKept,
    walkout_items_omitted: walkouts.length - walkoutsKept.length,
    change_fixed: cappedSum([changeFixedSum(fixes) as Centavos]),
    change_fix_items: fixesKept,
    change_fix_items_omitted: fixes.length - fixesKept.length,
    by_method: byMethod,
    cash_movements: movements,
    safe_drops: drops,
    safe_drops_over: safeDropsOver(drops, expected),
    // TM-2278 (proposed, "salida-aviso"): the Salidas that took the drawer below zero
    over_drawer_cash_outs: overDrawerCashOuts(shift.id, movements, expected),
    opening_float: standingFloat(shift),
    expected_cash: expected,
    counted_cash: count,
    difference: count === null ? null : cappedSum([count, negateCentavos(expected)]),
    paid_not_in_sales: cappedSum(
      [...notInSales.values()].flatMap((row) => row.map((p) => p.amount)),
    ),
    // #1822 (proposed, "mesas-abiertas"): the part of it on tables open at the cut
    paid_on_open_orders: paidOnOpenOrders(shift, taken, notInSales),
    open_orders: keptOpenOrders(openRows),
    open_orders_count: openRows.length,
    open_orders_due: cappedSum(openRows.map((r) => r.due)),
    owing_orders: keptOwingOrders(owingRows),
    owing_orders_count: owingRows.length,
    owing_orders_due: owingOrdersDue(owingRows),
    sales_paid_elsewhere: cappedSum(
      closed.flatMap((o) =>
        (o.payments ?? [])
          .filter((p) => p.reversal == null && !inMoney.has(p.id) && !reviewIds.has(p.id))
          .map((p) => p.amount),
      ),
    ),
    qr_in_review: inReviewKept,
    qr_in_review_omitted: inReview.length - inReviewKept.length,
    qr_in_review_amount: cappedSum(inReview.map((r) => r.amount)),
    qr_in_review_tips: cappedSum(inReview.map((r) => r.tip)),
    stray_payments: strays.kept,
    stray_payments_omitted: omittedOf(strays.all),
    after_close: afterKept,
    after_close_omitted: omittedOf(after),
    paid_into_closed: intoClosed.kept,
    paid_into_closed_omitted: omittedOf(intoClosed.all),
    // needs the server's receipts: the server's corte lists them when the tablet syncs
    moved_sales: [],
    moved_sales_omitted: 0,
    hand_ins: handsKept,
    hand_ins_omitted: omittedOf(hands),
  };
}

/**
 * D21: the card payments in the shift's money that carry no reference, counted and summed (the
 * same payments `by_method` sums, so a kept-cash slip shows on the corte). Client-side only:
 * the server's corte has no such field.
 */
export function cardsWithoutReference(input: LocalReportInput): {
  count: number;
  amount: Centavos;
} {
  const { shift } = input;
  const weekdays = input.closedWeekdays ?? [];
  const known = shiftsById([
    ...input.shifts.filter((s) => s.location_id === shift.location_id),
    shift,
  ]);
  const ours = input.orders.filter((o) => o.location_id === shift.location_id);
  const taken = ordersTaken(shift, ours, known, weekdays);
  const reviewIds = qrInReviewIds(ours);
  const none = countedPayments(shift, taken, known, weekdays).filter(
    (p) => p.method === 'card' && !reviewIds.has(p.id) && (p.reference ?? '').trim() === '',
  );
  return { count: none.length, amount: cappedSum(none.map((p) => p.amount)) };
}

/** The ids of the `qr` payments of the orders marked `device_qr_fact` (#950; the server's `_in_review_ids`). */
export function qrInReviewIds(orders: readonly Order[]): Set<string> {
  const ids = new Set<string>();
  for (const o of orders) {
    if (!(o.flags ?? []).includes('device_qr_fact')) continue;
    for (const p of o.payments ?? []) if (p.method === 'qr') ids.add(p.id);
  }
  return ids;
}

/** The payments in review that are in the shift's money, by instant then id (#950). */
function qrInReview(
  orders: readonly Order[],
  counted: readonly Payment[],
  reviewIds: ReadonlySet<string>,
): QrInReview[] {
  const inMoney = new Set(counted.map((p) => p.id));
  const rows: QrInReview[] = [];
  for (const o of orders) {
    for (const p of o.payments ?? []) {
      if (!reviewIds.has(p.id) || !inMoney.has(p.id)) continue;
      rows.push({
        order_id: o.id,
        folio: o.folio,
        payment_id: p.id,
        amount: p.amount,
        tip: p.tip ?? ZERO,
        created_by: p.created_by,
        created_at: p.created_at,
        device_id: p.device_id,
      });
    }
  }
  return rows.sort(
    (a, b) =>
      Date.parse(a.created_at) - Date.parse(b.created_at) ||
      (a.payment_id < b.payment_id ? -1 : a.payment_id > b.payment_id ? 1 : 0),
  );
}

/**
 * #1250, #1449: one line per person for the cash in the shift's money (the counted payments, as
 * in `by_method`) that a waiter took at the table (`at_table`), by person id as text, with what
 * the cashier has received from her and (#1475) what she still has to hand over, and (#1824)
 * what she handed over of payments reversed since, also for a person whose only cash here was
 * so reversed: the server's `_hand_ins`.
 */
export function handIns(
  payments: readonly Payment[],
  cash: TableCash,
  /** #1487: what later shifts received of what she still had here; at most that leaves `pending`. */
  later: ReadonlyMap<string, number> = new Map(),
  /** #1502: what managers wrote off of it; at most what the receipts left leaves `pending`. */
  off: ReadonlyMap<string, number> = new Map(),
  /** #1824: another open shift's cash of hers this drawer received, reversed since. */
  revertedHere: ReadonlyMap<string, number> = new Map(),
): HandIn[] {
  const rows = new Map<string, Payment[]>();
  for (const p of payments) {
    if (!atTable(p)) continue;
    rows.set(p.created_by, [...(rows.get(p.created_by) ?? []), p]);
  }
  const byPerson = new Map(cash.hands.map((h) => [h.staffId, h]));
  for (const h of cash.hands) {
    if ((h.pending > 0 || h.reverted > 0) && !rows.has(h.staffId)) rows.set(h.staffId, []);
  }
  for (const [who, amount] of revertedHere) if (amount > 0 && !rows.has(who)) rows.set(who, []);
  return [...rows.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([staff_id, mine]) => {
      const owed = byPerson.get(staff_id)?.pending ?? ZERO;
      const after = Math.min(later.get(staff_id) ?? 0, owed) as Centavos;
      const gone = Math.min(off.get(staff_id) ?? 0, owed - after) as Centavos;
      return {
        staff_id,
        count: mine.length,
        amount: cappedSum(mine.map((p) => p.amount)),
        tips: cappedSum(mine.map((p) => p.tip ?? ZERO)),
        received: cappedSum([byPerson.get(staff_id)?.received ?? ZERO]),
        pending: cappedSum([(owed - after - gone) as Centavos]),
        received_after_close: cappedSum([after]),
        written_off: cappedSum([gone]),
        // #1522: what other open shifts' drawers received of it (`PendingHandIn.elsewhere`)
        received_elsewhere: cappedSum([byPerson.get(staff_id)?.elsewhere ?? ZERO]),
        // #1824: what she handed over here of payments reversed since
        reverted: cappedSum([
          byPerson.get(staff_id)?.reverted ?? ZERO,
          (revertedHere.get(staff_id) ?? 0) as Centavos,
        ]),
      };
    });
}

/** At most `LIST_MAX` rows: the biggest (the earlier of equal ones), still in their own order. */
export function keepBiggest<T>(rows: readonly T[], size: (row: T) => bigint): T[] {
  if (rows.length <= LIST_MAX) return [...rows];
  // exact (bigint): amount + tip of two rows can pass 2^53, where plain numbers tie wrongly
  const ranked = rows
    .map((r, i) => ({ i, size: size(r) }))
    .sort((a, b) => (a.size === b.size ? a.i - b.i : a.size > b.size ? -1 : 1));
  const keep = new Set(ranked.slice(0, LIST_MAX).map((r) => r.i));
  return rows.filter((_, i) => keep.has(i));
}

/** At most this many rows in each list of a corte (`SHIFT_REPORT_LIST_MAX`). */
const LIST_MAX = 50;

/**
 * Each courtesy of the shift's closed tickets (#847), by instant to the millisecond then the
 * line's id; the list keeps the `LIST_MAX` biggest (the earlier of equal ones), still in that
 * order, like the server's `_courtesies` and `_kept`.
 */
export function courtesyItems(closed: readonly Order[]): {
  all: CourtesyItem[];
  kept: CourtesyItem[];
} {
  const all: CourtesyItem[] = [];
  for (const o of closed) {
    for (const l of o.lines ?? []) {
      const d = l.discount;
      if (l.void != null || l.superseded_by != null || d?.kind !== 'courtesy') continue;
      // #1744: a courtesy on some of the units lists those and the courtesy's own part, never
      // the order discount's share of the units still charged (the server's `_courtesy_part`)
      const units = courtesyUnitsOf(l);
      all.push({
        order_id: o.id,
        folio: o.folio,
        table_label: o.table_label ?? null,
        line_id: l.id,
        name: l.name,
        qty: units === null ? l.qty : (String(units) as DecimalString),
        amount: units === null ? l.amounts.discount : discountAmount(l.amounts.gross, d, l.qty),
        reason_code: d.reason_code,
        note: d.note ?? null,
        by: d.by,
        authorized_by: d.authorized_by ?? null,
        at: d.at,
      });
    }
  }
  all.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.line_id < b.line_id ? -1 : 1));
  if (all.length <= LIST_MAX) return { all, kept: all };
  const ranked = all
    .map((c, i) => ({ i, amount: c.amount }))
    .sort((a, b) => b.amount - a.amount || a.i - b.i);
  const keep = new Set(ranked.slice(0, LIST_MAX).map((r) => r.i));
  return { all, kept: all.filter((_, i) => keep.has(i)) };
}

/**
 * The corte as the lines of a 58 mm ticket, for reading on the screen (the paper is the same).
 * `detail` false (#1686): each case's total without its rows, which the screen lists in groups.
 */
export function shiftReportLines(
  report: ShiftReport,
  context: TicketContext,
  nowIso: string,
  detail = true,
) {
  const ticket = shiftReportTicket({ report, printedAt: nowIso, context, detail });
  return ticketToText(composeTicket(ticket, previewProfile(58)));
}

/**
 * Every reason code the corte prints, with its words (cash movements and, since #847, the
 * reasons of a courtesy): a code the settings no longer list prints as it is.
 */
export function corteReasonWords(settings: {
  cash_movement_reasons?: { code: string; label_es: string }[];
  discount_reasons?: { code: string; label_es: string }[];
}): Record<string, string> {
  const words: Record<string, string> = {};
  for (const r of settings.discount_reasons ?? []) words[r.code] = r.label_es;
  for (const r of settings.cash_movement_reasons ?? []) words[r.code] = r.label_es;
  return words;
}

/** The reasons for a cash movement: code and words, in the settings' order. */
export async function readCashReasons(db: LocalDb): Promise<{ code: string; label: string }[]> {
  const settings = await readState<{
    cash_movement_reasons?: { code: string; label_es: string }[];
  }>(db, 'settings');
  return (settings?.cash_movement_reasons ?? []).map((r) => ({ code: r.code, label: r.label_es }));
}

/** The corte of one shift from the device, and what the ticket needs to name things. */
export async function readShiftReport(
  db: LocalDb,
  shiftId: string,
): Promise<{
  report: ShiftReport;
  context: TicketContext;
  tables: Record<string, string>;
} | null> {
  const shiftRow = (await db.query(`SELECT doc FROM pos_shift WHERE id = ?`, [shiftId]))[0];
  const context = await readTicketContext(db);
  if (shiftRow === undefined || context === null) return null;
  const shift = JSON.parse(String(shiftRow.doc)) as Shift;
  const movements =
    // #1487: and a later shift's receipts of what this one's close left, with their corrections
    // (#1511: or of a waiter's cash of it received in another open shift);
    // #1505: none the server refused (`cash_pending.refused`): it stored none of them
    (
      await db.query(
        `SELECT doc FROM pos_cash_movement
        WHERE (shift_id = ?
           OR json_extract(doc, '$.from_shift_id') = ?
           OR json_extract(doc, '$.corrects_id') IN (
                SELECT id FROM pos_cash_movement WHERE json_extract(doc, '$.from_shift_id') = ?))
          AND id NOT IN (SELECT movement_id FROM cash_pending WHERE refused IS NOT NULL)`,
        [shiftId, shiftId, shiftId],
      )
    ).map((row) => JSON.parse(String(row.doc)) as CashMovement);
  const reasons = corteReasonWords(
    (await readState<Parameters<typeof corteReasonWords>[0]>(db, 'settings')) ?? {},
  );
  const location = await readState<Location>(db, 'location');
  const input: LocalReportInput = {
    shift,
    shifts: await heldShifts(db),
    orders: await withKeptOrders(db, shift, await heldOrders(db)), // #1427
    movements,
    names: context.staff,
    locationName: context.location.name,
    closedWeekdays: location?.closed_weekdays ?? [],
    // #1632: tips owed to waiters where they collect, read against every payout the device
    // holds (another drawer's may pay this shift's tips)
    waitersCollect: location?.waiters_collect ?? false,
    tipPayouts: (
      await db.query(
        `SELECT doc FROM pos_cash_movement WHERE json_extract(doc, '$.kind') = 'tip_payout'
          AND id NOT IN (SELECT movement_id FROM cash_pending WHERE refused IS NOT NULL)`,
      )
    ).map((row) => JSON.parse(String(row.doc)) as CashMovement),
  };
  // #1930: the catalog's off-menu items, so the corte lists the dishes not on the menu
  input.offMenu = new Set(
    (await db.query(`SELECT id FROM menu_item WHERE json_extract(doc, '$.off_menu') = 1`)).map(
      (row) => String(row.id),
    ),
  );
  const report = localShiftReport(input);
  const cardsNoReference = cardsWithoutReference(input);
  // #1888: what each delivery app pays, apart in the corte
  const deliveryApps = deliveryAppTotals(input);
  // #1970: the table of each bill a listed void is on, so the corte says "Mesa 2", not a folio
  const voided = new Set((report.void_items ?? []).map((v) => v.order_id));
  const tables: Record<string, string> = {};
  for (const o of input.orders) {
    if (voided.has(o.id) && o.table_label != null) tables[o.id] = o.table_label;
  }
  return {
    report,
    tables,
    context: {
      ...context,
      reasons: { ...context.reasons, ...reasons },
      ...(cardsNoReference.count > 0 ? { cardsNoReference } : {}),
      ...(deliveryApps.length > 0 ? { deliveryApps } : {}),
    },
  };
}
