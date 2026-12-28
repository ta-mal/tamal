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
  /** The v3 event proof (`proveEventAuthorization`, kind `kitchen_closed_allowed`). */
  proof: string;
}

/**
 * The lines the order's counted `kitchen_closed_allowed` events let through: those the server did
 * not mark `unproven`. A `line_ids` that is not a list, or an entry that is not text, lets
 * nothing through (the twin of `tamal_pos_core.kitchen.allowed_lines`). Ids in lower case.
 */
export function allowedLines(order: Pick<Order, 'events'>): Set<string> {
  const lines = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_closed_allowed' || event.unproven === true) continue;
    const named: unknown = event.data?.line_ids;
    if (!Array.isArray(named)) continue;
    for (const raw of named as unknown[]) if (typeof raw === 'string') lines.add(raw.toLowerCase());
  }
  return lines;
}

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
      line_ids: input.lineIds.map((lineId) => lineId.toLowerCase()),
      cycle: cancelCycle(order),
    }),
    id: input.eventId,
    authorized_by: input.authorizedBy,
    authorization_proof: input.proof,
  };
  return saved(order, at, {}, [event]);
}
