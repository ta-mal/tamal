import type { Order, OrderLine } from '@tamal/api-client';

/**
 * #1649 (proposed, recommended default "para-cuando"): a take-out for later. The tablet's copy of
 * `tamal_pos_core.pickup`, held to it by `packages/pos-core/tests/vectors/pickup.json`
 * (`pickup.vectors.test.ts`).
 *
 * The cashier's "¿Para cuándo?" writes `pickup_at` on this tablet's own clock (with its clock
 * `changed_at.pickup`) and clears `pickup_due_at`; the server puts it on its own clock
 * (`pickup_due_at`) from the push's clocks. The sent dishes stay off every Cocina screen until
 * `KITCHEN_LEAD_MINUTES` before `pickup_due_at`, read on the server's clock (`onServerClock`), or a
 * "Mandar ya" (`kitchen_fired`). Until the server has answered for a pickup time the order stays
 * held: the kitchen fire happens on the server's clock once it syncs.
 */

/** How long before the pickup the dishes reach the kitchen: the contract's `KITCHEN_LEAD_MINUTES`. */
export const KITCHEN_LEAD_MINUTES = 15;
export const KITCHEN_LEAD_MS = KITCHEN_LEAD_MINUTES * 60_000;

type PickupFacts = Pick<Order, 'pickup_at' | 'pickup_due_at' | 'events'>;

/** When the held dishes reach the kitchen (ms, server's clock); null: no pickup time, or none yet. */
export function fireAtMs(order: PickupFacts): number | null {
  if (order.pickup_at == null || order.pickup_due_at == null) return null;
  const due = Date.parse(order.pickup_due_at);
  return Number.isNaN(due) ? null : due - KITCHEN_LEAD_MS;
}

/** A person tapped "Mandar ya": nothing holds the order again. */
export function firedEarly(order: Pick<Order, 'events'>): boolean {
  return (order.events ?? []).some((event) => event.kind === 'kitchen_fired');
}

/**
 * The order's sent dishes are not on any Cocina screen yet ("Programados" lists it). Only a
 * take-out is ever held: a pickup time on a table's order never hides its tickets.
 */
export function heldFromKitchen(
  order: PickupFacts & Pick<Order, 'channel'>,
  serverNowMs: number,
): boolean {
  if (order.channel !== 'takeout') return false;
  // TODO: #1652 a seating then "Deshacer" (#1693) should end the hold like `kitchen_fired`: its tickets already printed.
  if (order.pickup_at == null || firedEarly(order)) return false;
  const fire = fireAtMs(order);
  return fire === null || serverNowMs < fire;
}

/**
 * TM-2138 (proposed): the corte's label for a dish taken off while its take-out was still held
 * ("Programado": the kitchen never had it), read from the documents' stamps alone: the void's `at`
 * before the fire time and before any "Mandar ya" stamp, and never a void a manager allowed or a
 * dish already made. The twin of
 * `tamal_pos_core.held_takeout.taken_back_while_held`; whether the void needed a PIN is the
 * server's, by its receipts.
 */
export function takenBackWhileHeld(
  order: PickupFacts & Pick<Order, 'channel'>,
  line: Pick<OrderLine, 'sent_at' | 'void'>,
): boolean {
  if (order.channel !== 'takeout' || order.pickup_at == null) return false;
  const fire = fireAtMs(order);
  if (fire === null || line.void == null || line.sent_at == null) return false;
  // A manager's void, or a prepared dish, is never "never in the kitchen", whatever the clock.
  if (line.void.authorized_by != null || line.void.was_prepared) return false;
  const at = Date.parse(line.void.at);
  if (Number.isNaN(at) || at >= fire) return false;
  return !(order.events ?? []).some(
    (event) => event.kind === 'kitchen_fired' && Date.parse(event.at) <= at,
  );
}

/**
 * When the guest comes, for the screens and tickets ("Recoge 13:40"): the server's reading once it
 * has answered, else this tablet's own (an offline tablet still shows the time it was told).
 */
export function pickupMs(order: Pick<Order, 'pickup_at' | 'pickup_due_at'>): number | null {
  const shown = order.pickup_due_at ?? order.pickup_at;
  if (shown == null) return null;
  const ms = Date.parse(shown);
  return Number.isNaN(ms) ? null : ms;
}
