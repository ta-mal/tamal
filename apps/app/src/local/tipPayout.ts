import type { CashMovement, Centavos, Order } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { atTable, crossStands } from './handIn';

/**
 * #1576 (proposed, recommended default "propina-tuya"): a waiter keeps the cash tips she took at
 * the table, and the cashier pays her card tips from the drawer when she hands in ("Recibir"): a
 * `tip_payout` movement naming her (`from_staff_id`) and the card payments whose tips it pays
 * (`covers_payment_ids`). A tip is paid by the earliest payout that names it (`tipsPaidOf`), so
 * every device ends the same in any order of arrival. The server's
 * `tamal_pos_core.tip_payout`.
 */

/** A payout of a waiter's card tips from the drawer. */
export function isTipPayout(m: Pick<CashMovement, 'kind'>): boolean {
  return m.kind === 'tip_payout';
}

/**
 * #1591 (proposed): whether `payout` pays the tip of payment `paymentId`, given each payment's
 * order (`orders`, by payment id): a card payment with a tip of the waiter it names, the one who
 * held the order when it was paid (`waiterAt`). True when the order is not held: nothing can be
 * told (a device asks only about orders it holds). The server's `pays`.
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
    pay?.method === 'card' &&
    (pay.tip ?? 0) > 0 &&
    waiterAt(order, Date.parse(pay.created_at)) === payout.from_staff_id
  );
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

/**
 * Who held the order when it was paid at `atMs`: the waiter before the first hand-over that came
 * after it, else the one the last hand-over before it named, else the one the hand-overs leave
 * holding it (`holderOf`; never `assigned_to` alone, #1591 security review). A tip stays
 * with the person who served the table when it was paid, even if the table is handed over later.
 */
// TODO: #1602: leave out hand-overs the server flags (a `from` that was not the holder then, or
// made by neither the holder nor a manager), once it checks them.
export function waiterAt(order: Order, atMs: number): string {
  const moves = (order.events ?? [])
    .flatMap((e) => {
      const { from, to } = e.data ?? {};
      return e.kind === 'waiter_changed' && typeof from === 'string' && typeof to === 'string'
        ? [{ id: e.id, at: Date.parse(e.at), from, to }]
        : [];
    })
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  const first = moves[0];
  if (first === undefined) return holderOf(order, []);
  // #1591 security review: before the first hand-over the table was its `from` only when
  // hand-overs lead to her from who opened it (#1275, clocks reversed); else who opened it, as a
  // silent reassign can steer that `from`
  let who = reachedFrom(order.opened_by, moves).has(first.from) ? first.from : order.opened_by;
  for (const move of moves) {
    if (move.at > atMs) return who;
    who = move.to;
  }
  // #1275: an event carries the tablet's clock, so two quick hand-overs from a fast tablet can
  // leave the events in another order than the real one: after the last, the counts answer.
  return holderOf(order, moves);
}

/** Who opened the order and everyone hand-overs lead to from her, in any clock order. */
function reachedFrom(
  openedBy: string,
  moves: readonly { from: string; to: string }[],
): Set<string> {
  const seen = new Set([openedBy]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const { from, to } of moves) {
      if (seen.has(from) && !seen.has(to)) {
        seen.add(to);
        grew = true;
      }
    }
  }
  return seen;
}

/**
 * Who holds the order after its last hand-over, from the facts never rewritten, never from
 * `assigned_to` (#1591 security review: a reassign with no hand-over, and `changeWaiter`'s next
 * hand-over from it, must not move a tip; the server flags it later, #1602): who opened the order
 * counts 1 and each hand-over adds 1 to its `to` and takes 1 from its `from`, so in an honest
 * history the holder alone ends at 1 in any order of the events' clocks (#1275). Else (a broken
 * history) the last hand-over's `to` above 0, else the last `to`. The cost: when two offline
 * tablets hand the same table on at once, the wrong one can end above 0 (#1602).
 */
function holderOf(order: Order, moves: readonly { from: string; to: string }[]): string {
  const held = new Map<string, number>([[order.opened_by, 1]]);
  for (const { from, to } of moves) {
    held.set(to, (held.get(to) ?? 0) + 1);
    held.set(from, (held.get(from) ?? 0) - 1);
  }
  const above = [...held].filter(([, n]) => n > 0).map(([who]) => who);
  if (above.length === 1) return above[0] ?? order.opened_by;
  const tos = moves.map((m) => m.to);
  const later = tos.filter((to) => (held.get(to) ?? 0) > 0);
  return (later.length > 0 ? later : tos).at(-1) ?? order.opened_by;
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
}

/**
 * One waiter's tips of her business day, as "Mi turno" counts them (the live payments of today's
 * orders she held when each was paid, `waiterAt`), split by who holds the money: the cash tips
 * she took at the table herself are in her hand; her card tips are paid by the cashier, those a
 * payout named already are paid. Tips of other methods (transfer, QR, a cash tip the register
 * took) are not here.
 */
export function waiterTipsOf(input: WaiterTipsInput): WaiterTips {
  const { staffId, today } = input;
  // #1591 (proposed): a tip is paid only by a standing payout to the waiter who earned it
  // (`pays`), so a cashier's payout to someone else leaves it owed to her. The price: a late
  // hand-over that makes an already paid tip another waiter's owes it to her again
  const paid = tipsPaidOf(input.movements, undefined, input.orders);
  const day = input.orders.filter(
    (o) => o.location_id === input.locationId && today !== null && o.business_date === today,
  );
  const tipped = (o: Order) =>
    (o.payments ?? []).filter((p) => p.reversal == null && (p.tip ?? 0) > 0);
  // the cash in her hand is what she took herself (her hand-in's rule: `created_by`)
  const kept = day.flatMap((o) => tipped(o).filter((p) => atTable(p) && p.created_by === staffId));
  const open = input.openShifts ?? new Set<string>();
  const here = input.orders.filter((o) => o.location_id === input.locationId);
  const card = here
    .flatMap((o) =>
      tipped(o).filter(
        (p) =>
          p.method === 'card' &&
          ((today !== null && o.business_date === today) || open.has(p.shift_id)) &&
          waiterAt(o, Date.parse(p.created_at)) === staffId,
      ),
    )
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
  // `tipped` kept only payments with a tip above 0
  const tipOf = (p: { tip?: Centavos | null }): Centavos => p.tip ?? (0 as Centavos);
  // every payment in `card` is hers, so a payout that pays it is a payout to her
  const cardOwed = card.filter((p) => !paid.has(p.id)).map((p) => ({ id: p.id, tip: tipOf(p) }));
  return {
    cashKept: cappedSum(kept.map(tipOf)),
    cardOwed,
    cardOwedTotal: cappedSum(cardOwed.map((p) => p.tip)),
    cardPaid: cappedSum(card.filter((p) => paid.has(p.id)).map(tipOf)),
  };
}
