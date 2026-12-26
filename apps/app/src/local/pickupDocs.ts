import type { Order } from '@tamal/api-client';
import { firedEarly } from './pickup';
import { type Actor, eventOf, instantOf, PosError, requireOpen, saved } from './orderDocs';
import { later } from './transferDocs';

/**
 * #1649 (proposed, recommended default "para-cuando"): "¿Para cuándo?" of a take-out, and
 * "Mandar ya", as pure functions like `transferDocs.ts` (contract section 5: `pickup_at` is a fact
 * with its own clock `changed_at.pickup`; `kitchen_fired` is an event, added by id).
 */

/**
 * The time the guest comes, on this tablet's clock (null: "Ahora", no time). It clears
 * `pickup_due_at`: the server writes its own reading again when it syncs. The same time changes
 * nothing. Open take-out orders only.
 */
export function setPickup(order: Order, pickupAt: string | null, actor: Actor): Order {
  requireOpen(order);
  if (order.table_id != null) {
    throw new PosError('not_table_less', 'an order with a table has no pickup time');
  }
  let clean: string | null = null;
  if (pickupAt !== null) {
    const ms = Date.parse(pickupAt);
    if (Number.isNaN(ms)) throw new PosError('bad_pickup', 'the pickup time is not a time');
    clean = instantOf(ms);
  }
  const same =
    clean === null
      ? order.pickup_at == null
      : order.pickup_at != null && Date.parse(order.pickup_at) === Date.parse(clean);
  if (same) return order;
  return saved(order, instantOf(actor.now), {
    pickup_at: clean,
    pickup_due_at: null,
    changed_at: { ...order.changed_at, pickup: later(order.changed_at?.pickup, actor.now) },
  });
}

/** "Mandar ya": the held dishes go to the kitchen now. One event; a second tap adds none. */
export function recordKitchenFired(order: Order, actor: Actor): Order {
  // A paid, closed take-out may still hold dishes for later (a counter pays first).
  if (order.status !== 'closed') requireOpen(order);
  if (firedEarly(order)) return order;
  const at = instantOf(actor.now);
  return saved(order, at, {}, [eventOf('kitchen_fired', actor, at, {})]);
}
