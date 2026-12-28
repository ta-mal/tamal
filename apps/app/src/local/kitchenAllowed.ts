import type { Order, OrderEvent } from '@tamal/api-client';
import { type Actor, cancelCycle, eventOf, instantOf, saved } from './orderDocs';

/** A manager's PIN that lets dishes past a closed kitchen (#1837). */
export interface KitchenAllowedInput {
  /** The event's id: the manager's proof is made for exactly this event. */
  eventId: string;
  /** The kitchen lines it lets through (each id in its canonical form). */
  lineIds: readonly string[];
  /** The manager, who holds `pos.sold_out`. */
  authorizedBy: string;
  /** The v4 proof (`proveKitchenAllowedAuthorization`) of exactly `allowanceIds(lineIds)`. */
  proof: string;
}

/**
 * The lines the order's counted `kitchen_closed_allowed` events let through: those the server did
 * not mark `unproven`. A `line_ids` that is not a non-empty list, or has an entry that is not an
 * id in canonical form (lower-case hex, 8-4-4-4-12), lets nothing of that event through (the twin
 * of `tamal_pos_core.kitchen.allowance_line_ids`). Nothing is lowercased on read.
 */
export function allowedLines(order: Pick<Order, 'events'>): Set<string> {
  const lines = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_closed_allowed' || event.unproven === true) continue;
    const named: unknown = event.data?.line_ids;
    if (!Array.isArray(named) || named.length === 0) continue;
    const ids = named as unknown[];
    if (!ids.every((raw) => typeof raw === 'string' && CANONICAL_ID.test(raw))) continue;
    for (const raw of ids as string[]) lines.add(raw);
  }
  return lines;
}

const CANONICAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The ids an allowance writes to `data.line_ids`, in this order: what its proof must sign. */
export const allowanceIds = (lineIds: readonly string[]): string[] =>
  lineIds.map((lineId) => lineId.toLowerCase());

/**
 * #1837 (proposed, "ultima-llamada"): Enviar of dishes for a kitchen station while the kitchen is
 * closed, allowed by a manager's PIN: a `kitchen_closed_allowed` event whose `by` is the person
 * sending (`pos.sell`), `authorized_by` the manager and `data` `{line_ids, cycle}`, the cycle the
 * order is in now, as a cancel's (`cancelCycle`): the proof signs it. The server lets those lines
 * through without flagging the order `kitchen_closed_sent`. Nothing else of the order changes.
 */
export function recordKitchenClosedAllowed(
  order: Order,
  input: KitchenAllowedInput,
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  const event: OrderEvent = {
    ...eventOf('kitchen_closed_allowed', actor, at, {
      line_ids: allowanceIds(input.lineIds),
      cycle: cancelCycle(order),
    }),
    id: input.eventId,
    authorized_by: input.authorizedBy,
    authorization_proof: input.proof,
  };
  return saved(order, at, {}, [event]);
}
