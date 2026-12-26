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
 * By card payment id, the payout that paid its tip: the earliest that names it, by
 * (`created_at`, id). The server's `tips_paid_of`. Security review: never a payout the server
 * holds as not a cashier's (`crossStands`: `permission_missing`, `identity_unverified`,
 * `unknown_staff`; its cash still left its drawer), so a waiter's own tablet cannot mark tips
 * paid. Given `staffId`, only payouts to her: what her "ya te las pagó" counts. What is still
 * owed reads every standing payout, whoever it names (`waiterTipsOf`).
 */
export function tipsPaidOf(
  movements: readonly CashMovement[],
  staffId?: string,
): Map<string, string> {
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
    for (const id of m.covers_payment_ids ?? []) if (!got.has(id)) got.set(id, m.id);
  }
  return got;
}

/**
 * Who held the order when it was paid at `atMs`: the waiter before the first hand-over that came
 * after it, else the one the last hand-over before it named, else the current one. A tip stays
 * with the person who served the table when it was paid, even if the table is handed over later.
 */
// TODO: #1591: leave out hand-overs the server flags (a `from` that was not the holder then, or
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
  if (first === undefined) return order.assigned_to;
  let who = first.from;
  for (const move of moves) {
    if (move.at > atMs) return who;
    who = move.to;
  }
  // #1275: after the last hand-over the order's own `assigned_to` answers: its clock is pushed
  // past the previous change, while an event carries the tablet's clock, so two quick hand-overs
  // from a fast tablet can leave the events in another order than the real one.
  return order.assigned_to;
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
  // a tip any standing payout paid is owed to nobody, whoever it went to (as the server reads
  // it): who held the table can change when a late hand-over arrives, and a tablet must never
  // offer to pay the same tip twice (skeptic review, round 2); "ya te las pagó" counts only
  // payouts to her
  // TODO: #1591: a payout the server flags for naming another waiter's payments pays nothing, so
  // her tips are owed again (today a cashier's payout to someone else hides them)
  const paidAny = tipsPaidOf(input.movements);
  const paidHer = tipsPaidOf(input.movements, staffId);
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
  const cardOwed = card.filter((p) => !paidAny.has(p.id)).map((p) => ({ id: p.id, tip: tipOf(p) }));
  return {
    cashKept: cappedSum(kept.map(tipOf)),
    cardOwed,
    cardOwedTotal: cappedSum(cardOwed.map((p) => p.tip)),
    cardPaid: cappedSum(card.filter((p) => paidHer.has(p.id)).map(tipOf)),
  };
}
