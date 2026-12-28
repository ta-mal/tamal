import type { Order } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { type Actor, eventOf, instantOf, PosError, requireOpen, saved } from './orderDocs';
import { activeQrCheckouts } from './qrPay';

/**
 * #1854 (proposed, recommended default "cerrar-en-cero", waiter loop r58): a bill its discounts
 * or courtesies leave at $0.00 (a staff meal, "Comida de personal" at 100 %) closes with one tap,
 * "Cerrar cuenta · $0.00", and no payment. The server knows the same rule
 * (`tamal_pos_core.zero_close`; shared vectors `packages/api-contracts/vectors/close_at_zero.json`).
 */

/**
 * Open, a dish that counts, a total of $0.00, nothing due and no payment standing. A bill with
 * no dish that counts is empty: "Cancelar cuenta", never this.
 */
export function canCloseAtZero(order: Order): boolean {
  return (
    order.status === 'open' &&
    (order.lines ?? []).some(counts) &&
    order.totals.total === 0 &&
    order.totals.due === 0 &&
    !(order.payments ?? []).some((p) => p.reversal == null)
  );
}

/**
 * Closes a bill `canCloseAtZero` offers (`not_free` otherwise), as a paid bill closes: `closed_at`
 * set once (the earliest stands, contract 5.5) and a `closed` event added by id. The event names
 * in `data.line_ids` the dishes that counted: a dish another tablet adds meanwhile is one no
 * close saw, and the server keeps it and flags the bill for a person.
 */
export function closeAtZero(order: Order, actor: Actor): Order {
  // TODO: #1855 a guest who tips on a bill closed at $0.00: today no tip is taken.
  // TODO: #1856 "Comida de personal" pre-fills 100 % in Descuento a la cuenta, and a 100 % chip.
  requireOpen(order);
  if (!canCloseAtZero(order)) {
    throw new PosError('not_free', `order ${order.folio} is not free: it is charged, or empty`);
  }
  // A guest paying by QR (#880) holds money the close would leave on a closed bill nobody sees,
  // as `closeIfPaid` and `cancelOrder` refuse too. Kept out of `canCloseAtZero` (the shared rule):
  // the hold is a fact of the moment, read on the server's clock.
  if (activeQrCheckouts(order, actor.now).length > 0) {
    throw new PosError('qr_in_progress', `order ${order.folio} has a guest paying by QR`);
  }
  const at = instantOf(actor.now);
  const lineIds = (order.lines ?? []).filter(counts).map((l) => l.id);
  return saved(order, at, { status: 'closed', closed_at: order.closed_at ?? at }, [
    eventOf('closed', actor, at, { line_ids: lineIds }),
  ]);
}

/**
 * The reason the bill is free, for "Quedó como Comida de personal.": the bill's discount when it
 * has one with a reason, else the one reason every dish's discount shares. Null: none, or more
 * than one.
 */
export function freeReason(order: Order): string | null {
  const whole = order.discount?.reason_code;
  if (whole != null && whole !== '') return whole;
  const reasons = new Set(
    (order.lines ?? []).filter(counts).map((l) => l.discount?.reason_code ?? ''),
  );
  const [only] = [...reasons];
  return reasons.size === 1 && only !== undefined && only !== '' ? only : null;
}
