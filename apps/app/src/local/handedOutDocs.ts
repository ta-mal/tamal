import type { Order } from '@tamal/api-client';
import { addOnOf, awaitingPickup, handedOutAtMs } from './handedOut';
import { type Actor, eventOf, instantOf, PosError, saved } from './orderDocs';

/**
 * #1817 (approved by ERMO 2026-12-27, "para-llevar-en-mesas"): "Entregar" as a pure function like
 * `pickupDocs.ts` (contract section 5: `picked_up` is an event, added by id, set once).
 */

/**
 * "Entregar": the bag went to the guest. One `picked_up` on the paid take-out, which stays closed
 * (it is never reopened for it). Already handed over: nothing new (the earliest stands). Anything
 * but a paid take-out is refused here: an unpaid one has Cobrar first.
 */
export function recordPickedUp(order: Order, actor: Actor): Order {
  if (handedOutAtMs(order) !== null) return order;
  if (!awaitingPickup(order)) {
    throw new PosError('not_awaiting_pickup', `order ${order.folio} is not a paid take-out`);
  }
  const at = instantOf(actor.now);
  return saved(order, at, {}, [eventOf('picked_up', actor, at, {})]);
}

/**
 * Whether the payment that just closed `after` also hands the bag over: a take-out paid at the
 * counter when the kitchen has nothing left for it (every dish marked Listo, or none sent to a
 * kitchen) is a guest who pays and takes it, as before #1817. A "+ Agregar" bill never does: it
 * goes out with its bag, on that bag's Entregar.
 */
export function handsOutWithPayment(before: Order, after: Order, kitchenDone: boolean): boolean {
  return (
    kitchenDone && before.status !== 'closed' && awaitingPickup(after) && addOnOf(after) === null
  );
}
