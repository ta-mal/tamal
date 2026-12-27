import type { Order, OrderEvent } from '@tamal/api-client';
import { type KitchenStaff, marksReady, vouchedIds } from '../modules/pos/order/allergy';
import { type Actor, eventOf, instantOf, saved } from './orderDocs';

/**
 * #1658 (proposed, recommended default, waiter loop r20): a "Listo" taken back on Cocina.
 *
 * "Volver a cocina" on a ticket of Cocina's "Listas" adds a `kitchen_recalled` event naming, by
 * id, the `kitchen_ready` events it takes back (`data.event_ids`). Events are added by id and never
 * rewritten: the "Listo" stays as it was and only stops counting, so the ticket is back on Cocina
 * and no tile or take-out card reads it ready. A later "Listo" is a new event and counts. Nothing
 * here reads a clock, so every device ends the same in any order of arrival.
 *
 * A recall counts by "Listo"'s own rule (`marksReady`: proven or vouched, and not by a person the
 * staff list shows without `pos.kitchen`). The server's twin is
 * `tamal_pos_core.kitchen_recall`, held to this by `packages/pos-core/tests/vectors/kitchen_recall.json`.
 */

/** An id in its canonical spelling (lowercase, hyphens), as the server compares it. */
const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Every event id a counted recall of the order names, whatever the event is. */
export function namedByRecalls(order: Pick<Order, 'events'>, kitchen: KitchenStaff): Set<string> {
  const vouched = vouchedIds(order);
  const named = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_recalled' || !marksReady(event, kitchen, vouched)) continue;
    for (const each of idsOf(event.data?.event_ids)) if (CANONICAL.test(each)) named.add(each);
  }
  return named;
}

/** The ids of the counted `kitchen_ready` events of the order a counted recall takes back. */
export function recalledReadyIds(order: Pick<Order, 'events'>, kitchen: KitchenStaff): Set<string> {
  const vouched = vouchedIds(order);
  const named = namedByRecalls(order, kitchen);
  const found = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_ready' || !named.has(event.id)) continue;
    if (marksReady(event, kitchen, vouched)) found.add(event.id);
  }
  return found;
}

/**
 * The "Listo" events of the order that count (`marksReady`, #1571, #1575, #1580) and that no
 * counted recall took back: what every screen reads as ready.
 */
export function countedReady(order: Pick<Order, 'events'>, kitchen: KitchenStaff): OrderEvent[] {
  const vouched = vouchedIds(order);
  const recalled = recalledReadyIds(order, kitchen);
  return (order.events ?? []).filter(
    (event) =>
      event.kind === 'kitchen_ready' &&
      !recalled.has(event.id) &&
      marksReady(event, kitchen, vouched),
  );
}

/** The ids a list of `data` names (`line_ids`, `remake_ids`), strings only. */
export function idsOf(raw: unknown): string[] {
  return Array.isArray(raw)
    ? (raw as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
}

/** The lines a counted, not recalled "Listo" names. */
export function readyLineIds(order: Pick<Order, 'events'>, kitchen: KitchenStaff): Set<string> {
  return new Set(countedReady(order, kitchen).flatMap((event) => idsOf(event.data?.line_ids)));
}

/**
 * #1597, #1673: the remakes a counted, not recalled "Listo" names (`remake_ids`): their REHACER
 * ticket was marked Listo. The server's twin is `tamal_pos_core.kitchen_ready_remakes`.
 */
export function readyRemakeIds(order: Pick<Order, 'events'>, kitchen: KitchenStaff): Set<string> {
  return new Set(countedReady(order, kitchen).flatMap((event) => idsOf(event.data?.remake_ids)));
}

/** "Volver a cocina": one `kitchen_recalled` naming the "Listo" events of a ticket. */
export function recordKitchenRecalled(
  order: Order,
  recall: { station_id: string; event_ids: readonly string[] },
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  return saved(order, at, {}, [
    eventOf('kitchen_recalled', actor, at, {
      station_id: recall.station_id,
      event_ids: [...recall.event_ids],
    }),
  ]);
}
