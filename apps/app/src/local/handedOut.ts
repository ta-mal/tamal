import type { Order } from '@tamal/api-client';
import { billNow } from './dishRefund';
import { standingWalkout } from './walkout';

/**
 * #1817 (approved by ERMO 2026-12-27, waiter loop r49, "para-llevar-en-mesas"): a take-out paid
 * before pickup stays on Mesas ("Para llevar") until "Entregar". The tablet's copy of
 * `tamal_pos_core.handed_out`, held to it by `packages/pos-core/tests/vectors/handed_out.json`
 * (`handedOut.vectors.test.ts`).
 *
 * "Entregar" is a `picked_up` event, set once: the earliest stands and nothing takes it back. A
 * "+ Agregar" bill is a take-out of its own whose `opened` event names, in `data.add_on_of`, the
 * bill it goes out with.
 */

const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Facts = Pick<Order, 'events'>;

/** When the bag went to the guest (ms): the earliest `picked_up`. Null: not yet. */
export function handedOutAtMs(order: Facts): number | null {
  let least: number | null = null;
  for (const event of order.events ?? []) {
    if (event.kind !== 'picked_up') continue;
    const ms = Date.parse(event.at);
    if (Number.isNaN(ms)) continue;
    least = least === null ? ms : Math.min(least, ms);
  }
  return least;
}

/**
 * Its dish refunds gave back the whole bill (or more): "Total actual" is $0.00, the closed
 * account's "Cuenta devuelta por completo" (`tamal_pos_core.handed_out.given_back_in_full`).
 */
export function givenBackInFull(order: Order): boolean {
  if (!(order.events ?? []).some((event) => event.kind === 'dish_refunded')) return false;
  const now = billNow(order)?.now;
  return now !== undefined && now <= 0;
}

/**
 * A take-out paid in full (closed) that nobody handed over yet: it waits on Mesas. An open one
 * keeps today's place ("Sin mesa"); a table's order and a quick sale never wait, nor does a
 * take-out given back in full (#1851's "Devolver toda la cuenta"): there is nothing to hand over,
 * so it goes to "Cuentas cerradas"; one dish given back leaves the rest waiting. Nor does a
 * take-out the guest walked out on (#1994's "Se fue sin pagar", while it stands): the guest is
 * gone, so there is no bag to hand over.
 */
export function awaitingPickup(order: Order): boolean {
  return (
    order.channel === 'takeout' &&
    order.status === 'closed' &&
    handedOutAtMs(order) === null &&
    !givenBackInFull(order) &&
    !walkedOut(order)
  );
}

/** A closed bill whose walkout stands (as `givenBackInFull`, only a bill with one reads money). */
function walkedOut(order: Order): boolean {
  if (!(order.events ?? []).some((event) => event.kind === 'walked_out')) return false;
  return standingWalkout(order) !== null;
}

/**
 * The bill a "+ Agregar" bill goes out with: `data.add_on_of` of the earliest `opened` event (by
 * its instant, then its id), only an id in canonical form that is not the order's own.
 */
export function addOnOf(order: Facts & Pick<Order, 'id'>): string | null {
  let first: { ms: number; id: string; named: unknown } | null = null;
  for (const event of order.events ?? []) {
    if (event.kind !== 'opened') continue;
    const ms = Date.parse(event.at);
    // An instant that does not read is no event the server would have stored (as `handedOutAtMs`).
    if (Number.isNaN(ms)) continue;
    if (first === null || ms < first.ms || (ms === first.ms && event.id < first.id)) {
      first = { ms, id: event.id, named: event.data?.add_on_of };
    }
  }
  const named = first?.named;
  if (typeof named !== 'string' || !CANONICAL.test(named)) return null;
  return named === order.id ? null : named;
}
