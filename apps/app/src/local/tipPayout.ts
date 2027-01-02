import type { CashMovement, Centavos, Order, Payment, TipPaidReversed } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { tipRefundedAt } from './dishRefund';
import { waiterAt } from './handOvers';
import { ofBusinessToday } from './orderDocs';
import { atTable, crossStands } from './handIn';
import { tableWhen } from './lineOrigins';

// #1602: who held the table, from the hand-overs the server can verify (`handOvers.ts`)
export { waiterAt };

/**
 * #1576 (proposed, recommended default "propina-tuya"): a waiter keeps the cash tips she took at
 * the table, and the cashier pays her card tips from the drawer when she hands in ("Recibir"): a
 * `tip_payout` movement naming her (`from_staff_id`) and the card payments whose tips it pays
 * (`covers_payment_ids`). A tip is paid by the earliest payout that names it (`tipsPaidOf`), so
 * every device ends the same in any order of arrival. The server's
 * `tamal_pos_core.tip_payout`.
 */

/**
 * #1708 (proposed, recommended default "spei-caja", waiter loop r27): the methods whose tip the
 * drawer owes like a card tip: the restaurant holds the money (in its bank, or with the voucher's
 * issuer), and the drawer pays it to the waiter in cash. "Card tip" below means any of them. The
 * server's `NOT_CASH_OWED`.
 */
// TODO: #871 decide whether a QR tip is owed like a card tip before any location turns QR on.
// TODO: #1711 list the payouts of voucher and "Otro" tips on the corte for review.
export const NOT_CASH_OWED: ReadonlySet<string> = new Set(['card', 'transfer', 'voucher', 'other']);

/**
 * #1708: which line of Mi turno and Caja a tip the drawer owes goes on: card, transfer, the rest
 * not paid in cash (`other`: a voucher or "Otro"), or (#1632) cash taken into a drawer.
 */
export type OwedTipKind = 'card' | 'transfer' | 'other' | 'cash';

export function owedTipKind(pay: Payment): OwedTipKind {
  if (pay.method === 'card' || pay.method === 'transfer' || pay.method === 'cash') {
    return pay.method;
  }
  return 'other';
}

/** A payout of a waiter's card tips from the drawer. */
export function isTipPayout(m: Pick<CashMovement, 'kind'>): boolean {
  return m.kind === 'tip_payout';
}

/**
 * A tip the drawer owes the waiter who held the table when it was paid (`waiterAt`): a card tip
 * (#1576), or (#1632, proposed, recommended default "como-tarjeta") a cash tip taken into a
 * drawer (not `at_table`) on a table (`table_id`) by someone other than that waiter. A cash tip
 * she took at the table is in her hand, and so is one she rang into a drawer herself; a counter
 * or takeout sale's stays in the drawer (skeptic review round 1, proposed). Whether the payment
 * stands is the caller's. #1708 (proposed, recommended default "spei-caja"): and a transfer,
 * voucher or "Otro" tip, as a card tip (`NOT_CASH_OWED`). The server's `owed_by_drawer`.
 */
export function owedByDrawer(pay: Payment, order: Order): boolean {
  if ((pay.tip ?? 0) <= 0) return false;
  if (NOT_CASH_OWED.has(pay.method)) return true;
  // #1693: the table the order had when it was paid, not now: a bar tab seated after its tip
  // (no PIN) must not turn the drawer's tip into a waiter's, nor "Deshacer" turn it back.
  // TODO: #1643 decide a waiter's named order with no table (#1246).
  // TODO: #1702 ignore a back-dated or unproven `table_changed` here, as hand-overs do.
  return (
    pay.method === 'cash' &&
    tableWhen(order, pay.created_at) !== null &&
    !atTable(pay) &&
    waiterAt(order, Date.parse(pay.created_at)) !== pay.created_by
  );
}

/** #1632: a cash tip the drawer owes (`owedByDrawer`), not a card one. */
function drawerCash(pay: Payment, order: Order): boolean {
  return pay.method === 'cash' && owedByDrawer(pay, order);
}

/**
 * #1591 (proposed): whether `payout` pays the tip of payment `paymentId`, given each payment's
 * order (`orders`, by payment id): a tip the drawer owes (`owedByDrawer`: a card tip, or #1632 a
 * cash tip taken into a drawer) of the waiter it names, the one who held the order when it was
 * paid (`waiterAt`). True when the order is not held: nothing can be told (a device asks only
 * about orders it holds). The server's `pays`.
 */
export function pays(
  payout: Pick<CashMovement, 'from_staff_id'>,
  paymentId: string,
  orders: ReadonlyMap<string, Order>,
): boolean {
  const order = orders.get(paymentId);
  if (order === undefined) return true;
  const pay = (order.payments ?? []).find((p) => p.id === paymentId);
  return (
    pay !== undefined &&
    owedByDrawer(pay, order) &&
    waiterAt(order, Date.parse(pay.created_at)) === payout.from_staff_id
  );
}

/**
 * #1632 (proposed): of `payments`, the tips the drawer owes a waiter (`owedByDrawer`, the payment
 * standing, a waiter holding the table when it was paid) no standing payout paid (`tipsPaidOf`
 * over every payout in `movements`, whatever drawer paid it). In centavos, stopped at the money
 * cap like the server's corte: its `tips_owed_to_waiters`. The server's `tips_owed_of`.
 */
export function tipsOwedOfPayments(
  payments: readonly Payment[],
  orders: readonly Order[],
  movements: readonly CashMovement[],
): Centavos {
  const owed = tipsOwedByWaiter(payments, orders, movements);
  return cappedSum([...owed.values()].flat());
}

/**
 * TM-2298 (proposed): `tipsOwedOfPayments` by waiter: each owed tip under the waiter who held the
 * table when it was paid (`waiterAt`), only waiters owed more than 0, each tip on its own (the
 * caller sums them). The server's `tips_owed_by_waiter`.
 */
export function tipsOwedByWaiter(
  payments: readonly Payment[],
  orders: readonly Order[],
  movements: readonly CashMovement[],
): Map<string, Centavos[]> {
  const byPayment = new Map<string, Order>();
  for (const o of orders) for (const p of o.payments ?? []) byPayment.set(p.id, o);
  const paid = tipsPaidOf(movements, undefined, orders);
  const owed = new Map<string, Centavos[]>();
  for (const pay of payments) {
    const order = byPayment.get(pay.id);
    if (order === undefined || pay.reversal != null || paid.has(pay.id)) continue;
    // #1679 (proposed): a tip a dish refund gave back to the guest is owed to nobody
    if (tipRefundedAt(order, pay.id) !== null) continue;
    const waiter = waiterAt(order, Date.parse(pay.created_at));
    const tip = pay.tip ?? (0 as Centavos);
    if (owedByDrawer(pay, order) && waiter !== null && tip > 0) {
      owed.set(waiter, [...(owed.get(waiter) ?? []), tip]);
    }
  }
  return owed;
}

/**
 * TM-2298 (proposed, skeptic review rounds 1 and 2): of this drawer's payouts, what paid tips
 * outside this corte's money (`inMoney`) and what paid no tip at all. Each payout pays the tips
 * `paidBy` says it pays; a tip of a payment held here (`tips`) and not in the money is outside.
 * What a payout paid beyond the tips it pays is outside when it names a payment not held here
 * (another shift's, unpriced), else it paid no tip (the wrong waiter, held, a second payout, or
 * more than its tips). A payout's amount goes to the tips of this money first, then to the
 * outside ones, so what it puts outside or unmatched never passes what it paid (skeptic review
 * round 3). In whole centavos, each stopped at the money cap. The server's `_payout_split`.
 */
export function payoutSplit(
  payouts: readonly CashMovement[],
  inMoney: ReadonlySet<string>,
  tips: ReadonlyMap<string, bigint>,
  paidBy: ReadonlyMap<string, string>,
): { outside: Centavos; unmatched: Centavos } {
  let outside = 0n;
  let unmatched = 0n;
  const least = (a: bigint, b: bigint): bigint => (a < b ? a : b);
  for (const m of payouts) {
    const mine = [...new Set(m.covers_payment_ids ?? [])].filter((i) => paidBy.get(i) === m.id);
    let pricedIn = 0n;
    let pricedOut = 0n;
    for (const i of mine) {
      const tip = tips.get(i);
      if (tip === undefined) continue;
      if (inMoney.has(i)) pricedIn += tip;
      else pricedOut += tip;
    }
    const amount = BigInt(m.amount);
    const inside = least(amount, pricedIn);
    const away = least(amount - inside, pricedOut);
    const rest = amount - inside - away;
    outside += away;
    if (rest > 0n && mine.some((i) => !tips.has(i))) outside += rest;
    else if (rest > 0n) unmatched += rest;
  }
  const cap = BigInt(Number.MAX_SAFE_INTEGER);
  return {
    outside: Number(least(outside, cap)) as Centavos,
    unmatched: Number(least(unmatched, cap)) as Centavos,
  };
}

/**
 * TM-2298 (proposed, recommended default (blind loop r160)): the corte's `tips_owed_by_waiter`
 * rows, the biggest first (then the staff id), each stopped at the money cap, at most `max`; and
 * how many it left out. The server's sort in `shift_report`.
 */
export function owedRows(
  owed: ReadonlyMap<string, readonly Centavos[]>,
  max: number,
): { rows: { staff_id: string; amount: Centavos }[]; omitted: number } {
  const sums = [...owed.entries()].map(([staff_id, tips]) => ({
    staff_id,
    whole: tips.reduce((sum, tip) => sum + BigInt(tip), 0n),
    amount: cappedSum(tips),
  }));
  sums.sort((a, b) =>
    a.whole !== b.whole ? (a.whole > b.whole ? -1 : 1) : a.staff_id < b.staff_id ? -1 : 1,
  );
  return {
    rows: sums.slice(0, max).map(({ staff_id, amount }) => ({ staff_id, amount })),
    omitted: Math.max(0, sums.length - max),
  };
}

/**
 * #1592 (proposed, recommended default "pagada-sin-ganar"): of `payments`, each reversed or
 * refunded one whose tip a standing payout paid (`tipsPaidOf` over every payout in `movements`,
 * whatever drawer paid it), with the waiter and the payout, by (`reversal.at`, id). Read from the
 * payment's set-once reversal and the payouts, so a refund that arrives before or after the
 * payout ends the same. The tip stays paid: nothing is owed again and no payout is undone; a
 * manager decides. The server's `paid_then_reversed`.
 */
export function paidThenReversed(
  payments: readonly Payment[],
  orders: readonly Order[],
  movements: readonly CashMovement[],
): TipPaidReversed[] {
  const byPayment = new Map<string, Order>();
  for (const o of orders) for (const p of o.payments ?? []) byPayment.set(p.id, o);
  const payouts = new Map(movements.filter(isTipPayout).map((m) => [m.id, m]));
  const paid = tipsPaidOf([...payouts.values()], undefined, orders);
  const rows: TipPaidReversed[] = [];
  for (const pay of payments) {
    const order = byPayment.get(pay.id);
    const payoutId = paid.get(pay.id);
    const staffId = payoutId === undefined ? null : (payouts.get(payoutId)?.from_staff_id ?? null);
    if (order === undefined || payoutId === undefined || staffId === null) continue;
    // #1679 (proposed): a tip a dish refund gave back, after (or before) its payout, too
    const back = pay.reversal != null ? pay.reversal.at : tipRefundedAt(order, pay.id);
    if (back === null) continue;
    rows.push({
      order_id: order.id,
      folio: order.folio,
      payment_id: pay.id,
      method: pay.method,
      tip: pay.tip ?? (0 as Centavos),
      staff_id: staffId,
      payout_id: payoutId,
      reversed_at: back,
    });
  }
  return rows.sort(
    (a, b) =>
      Date.parse(a.reversed_at) - Date.parse(b.reversed_at) ||
      (a.payment_id < b.payment_id ? -1 : a.payment_id > b.payment_id ? 1 : 0),
  );
}

/**
 * #1592 (proposed, "pagada-sin-ganar"): the tip of payment `paymentId` of `order` a standing
 * payout already paid, and the waiter it paid (`tipsPaidOf`): what "Revertir" tells the manager
 * before the PIN. Null when no payout paid it.
 */
export function tipPaidOutOf(
  order: Order,
  paymentId: string,
  movements: readonly CashMovement[],
): { tip: Centavos; staffId: string } | null {
  const payoutId = tipsPaidOf(movements, undefined, [order]).get(paymentId);
  const staffId = movements.find((m) => m.id === payoutId)?.from_staff_id ?? null;
  const pay = (order.payments ?? []).find((p) => p.id === paymentId);
  if (payoutId === undefined || staffId === null || pay === undefined) return null;
  return { tip: pay.tip ?? (0 as Centavos), staffId };
}

/**
 * By card payment id, the payout that paid its tip: the earliest that names it and pays it
 * (`pays`: #1591, to the waiter who earned it, read from `orders`), by (`created_at`, id). The
 * server's `tips_paid_of`. Security review: never a payout the server holds as not a cashier's
 * (`crossStands`: `permission_missing`, `identity_unverified`, `unknown_staff`; its cash still
 * left its drawer), so a waiter's own tablet cannot mark tips paid. Given `staffId`, only payouts
 * to her: what her "ya te las pagó" counts. A payout to anybody else pays nothing of her tips,
 * so a cashier cannot hide them by paying them to someone else.
 */
export function tipsPaidOf(
  movements: readonly CashMovement[],
  staffId?: string,
  orders: readonly Order[] = [],
): Map<string, string> {
  const byPayment = new Map<string, Order>();
  for (const o of orders) for (const p of o.payments ?? []) byPayment.set(p.id, o);
  const payouts = movements
    .filter(
      (m) =>
        isTipPayout(m) && crossStands(m) && (staffId === undefined || m.from_staff_id === staffId),
    )
    .sort(
      (a, b) =>
        Date.parse(a.created_at) - Date.parse(b.created_at) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const got = new Map<string, string>();
  for (const m of payouts) {
    for (const id of m.covers_payment_ids ?? []) {
      if (!got.has(id) && pays(m, id, byPayment)) got.set(id, m.id);
    }
  }
  return got;
}

export interface WaiterTips {
  /** The tips of her cash at the table today: in her hand, hers to keep. */
  cashKept: Centavos;
  /**
   * Her card tips today (or charged into a shift still open, `openShifts`) no payout paid yet, by
   * payment id, oldest first.
   */
  cardOwed: { id: string; tip: Centavos }[];
  /** The sum of `cardOwed`: what the cashier pays her at "Recibir". */
  cardOwedTotal: Centavos;
  /** Her card tips today a payout already paid. */
  cardPaid: Centavos;
  /**
   * #1632 (proposed, "como-tarjeta"): the cash tips taken into a drawer on her tables today (or
   * charged into a shift still open, `openShifts`) no payout paid yet, by payment id, oldest
   * first: in the drawer, the cashier pays them at "Recibir" with her card tips.
   */
  drawerCashOwed: { id: string; tip: Centavos }[];
  /** #1632: the sum of `drawerCashOwed`. */
  drawerCashOwedTotal: Centavos;
  /** #1632: her cash tips taken into a drawer today a payout already paid. */
  drawerCashPaid: Centavos;
  /**
   * #1708 (proposed, "spei-caja"): her transfer tips no payout paid yet, as `cardOwed`: the
   * restaurant has the money in its bank, and the cashier pays them at "Recibir".
   */
  transferOwed: { id: string; tip: Centavos }[];
  /** #1708: the sum of `transferOwed`. */
  transferOwedTotal: Centavos;
  /** #1708: her transfer tips a payout already paid. */
  transferPaid: Centavos;
  /** #1708: her voucher and "Otro" tips no payout paid yet, as `cardOwed`. */
  otherOwed: { id: string; tip: Centavos }[];
  /** #1708: the sum of `otherOwed`. */
  otherOwedTotal: Centavos;
  /** #1708: her voucher and "Otro" tips a payout already paid. */
  otherPaid: Centavos;
  /**
   * #1592 (proposed, "pagada-sin-ganar"): her tips of today (or of a shift still open) a payout
   * paid her whose payment was refunded or reversed since, oldest refund first: she has them, no
   * longer earned; a manager decides. Never in `cardPaid`, `drawerCashPaid` or anything owed.
   */
  paidReversed: { id: string; tip: Centavos; folio: string }[];
  /** #1592: the sum of `paidReversed`. */
  paidReversedTotal: Centavos;
}

export interface WaiterTipsInput {
  orders: readonly Order[];
  /** The standing movements the device holds (none the server refused). */
  movements: readonly CashMovement[];
  staffId: string;
  locationId: string;
  /** The location's business today; null: nothing counts. */
  today: string | null;
  /**
   * Skeptic review: shifts, by id, whose card tips count whatever the business day (Caja passes
   * its own open shift), so a shift left open past the day's end still pays the tips of its
   * evening (else they would drop out of Caja with no record).
   */
  openShifts?: ReadonlySet<string>;
  /**
   * #1592 security review round 1: the location's business day of an instant (`businessToday`),
   * so a tip paid her on an earlier day and refunded today is in `paidReversed`. Absent: only
   * the refunds of today's orders and of `openShifts` are.
   */
  dayOf?: ((instant: string) => string | null) | undefined;
}

/**
 * One waiter's tips of her business day, as "Mi turno" counts them (the live payments of today's
 * orders she held when each was paid, `waiterAt`), split by who holds the money: the cash tips
 * she took at the table herself are in her hand; her card tips are paid by the cashier, those a
 * payout named already are paid; #1632: so are the cash tips taken into a drawer on her tables
 * (`owedByDrawer`); #1708: and her transfer, voucher and "Otro" tips, as card tips. A QR tip is
 * not here (TODO #871).
 */
export function waiterTipsOf(input: WaiterTipsInput): WaiterTips {
  const { staffId, today } = input;
  // #1591 (proposed): a tip is paid only by a standing payout to the waiter who earned it
  // (`pays`), so a cashier's payout to someone else leaves it owed to her. The price: a late
  // hand-over that makes an already paid tip another waiter's owes it to her again
  const paid = tipsPaidOf(input.movements, undefined, input.orders);
  const day = input.orders.filter(
    (o) => o.location_id === input.locationId && ofBusinessToday(o.business_date, today),
  );
  // #1679 (proposed): a tip a dish refund gave back to the guest is hers no longer
  const tipped = (o: Order) =>
    (o.payments ?? []).filter(
      (p) => p.reversal == null && (p.tip ?? 0) > 0 && tipRefundedAt(o, p.id) === null,
    );
  // the cash in her hand is what she took herself (her hand-in's rule: `created_by`)
  const kept = day.flatMap((o) => tipped(o).filter((p) => atTable(p) && p.created_by === staffId));
  const open = input.openShifts ?? new Set<string>();
  const here = input.orders.filter((o) => o.location_id === input.locationId);
  // her tips the drawer owes (#1576 card, #1632 cash taken into a drawer), oldest first
  const owedOf = (kind: (p: Payment, o: Order) => boolean): Payment[] =>
    here
      .flatMap((o) =>
        tipped(o).filter(
          (p) =>
            kind(p, o) &&
            (ofBusinessToday(o.business_date, today) || open.has(p.shift_id)) &&
            waiterAt(o, Date.parse(p.created_at)) === staffId,
        ),
      )
      .sort(
        (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1),
      );
  const card = owedOf((p) => p.method === 'card');
  const drawer = owedOf(drawerCash);
  // #1708: her transfer, voucher and "Otro" tips, each kind on its own line
  const ofKind = (kind: OwedTipKind) => (p: Payment, o: Order) =>
    owedTipKind(p) === kind && owedByDrawer(p, o);
  const transfer = owedOf(ofKind('transfer'));
  const other = owedOf(ofKind('other'));
  // `tipped` kept only payments with a tip above 0
  const tipOf = (p: { tip?: Centavos | null }): Centavos => p.tip ?? (0 as Centavos);
  // every payment in `card` and `drawer` is hers, so a payout that pays it is a payout to her
  const unpaid = (list: Payment[]) =>
    list.filter((p) => !paid.has(p.id)).map((p) => ({ id: p.id, tip: tipOf(p) }));
  const cardOwed = unpaid(card);
  const drawerCashOwed = unpaid(drawer);
  const transferOwed = unpaid(transfer);
  const otherOwed = unpaid(other);
  // #1592: her refunded payments of the same days a payout to her paid, or refunded today
  const refunded = here.flatMap((o) =>
    (o.payments ?? []).filter(
      (p) =>
        p.reversal != null &&
        (ofBusinessToday(o.business_date, today) ||
          open.has(p.shift_id) ||
          (today !== null && input.dayOf?.(p.reversal.at) === today)),
    ),
  );
  const paidReversed = paidThenReversed(refunded, input.orders, input.movements)
    .filter((r) => r.staff_id === staffId)
    .map((r) => ({ id: r.payment_id, tip: r.tip, folio: r.folio }));
  return {
    cashKept: cappedSum(kept.map(tipOf)),
    cardOwed,
    cardOwedTotal: cappedSum(cardOwed.map((p) => p.tip)),
    cardPaid: cappedSum(card.filter((p) => paid.has(p.id)).map(tipOf)),
    drawerCashOwed,
    drawerCashOwedTotal: cappedSum(drawerCashOwed.map((p) => p.tip)),
    drawerCashPaid: cappedSum(drawer.filter((p) => paid.has(p.id)).map(tipOf)),
    transferOwed,
    transferOwedTotal: cappedSum(transferOwed.map((p) => p.tip)),
    transferPaid: cappedSum(transfer.filter((p) => paid.has(p.id)).map(tipOf)),
    otherOwed,
    otherOwedTotal: cappedSum(otherOwed.map((p) => p.tip)),
    otherPaid: cappedSum(other.filter((p) => paid.has(p.id)).map(tipOf)),
    paidReversed,
    paidReversedTotal: cappedSum(paidReversed.map((r) => r.tip)),
  };
}
