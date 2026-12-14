import type { Order, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { type Actor, eventOf, instantOf, PosError, requireOpen, saved, uuidv7 } from './orderDocs';

/**
 * Moving an order to another table, handing it to another waiter and joining two orders (#170),
 * as pure functions like `orderDocs.ts`. Contract section 5: the table and the waiter are facts
 * with their own clock (`changed_at`), a new clock is at least 1 ms after the one it replaces,
 * events are only added, and a merge is one action (client rule 17).
 */

/** A new clock for a fact: the device's time, but never behind the clock it replaces. */
export function later(previous: string | null | undefined, now: number): string {
  const before = previous == null ? Number.NaN : Date.parse(previous);
  return instantOf(Number.isNaN(before) ? now : Math.max(now, before + 1));
}

/** Moves an open order to a table nobody has. Moving it to the table it is on changes nothing. */
export function moveTable(order: Order, table: { id: string; label: string }, actor: Actor): Order {
  requireOpen(order);
  if (order.table_id == null) {
    throw new PosError('not_dine_in', 'an order with no table has no table to move');
  }
  if (order.table_id === table.id) return order;
  const at = instantOf(actor.now);
  return saved(
    order,
    at,
    {
      table_id: table.id,
      table_label: table.label,
      changed_at: { ...order.changed_at, table: later(order.changed_at?.table, actor.now) },
    },
    [
      eventOf('table_changed', actor, at, {
        from_table_id: order.table_id,
        from_table_label: order.table_label ?? '',
        to_table_id: table.id,
        to_table_label: table.label,
      }),
    ],
  );
}

/** Hands an open order to another waiter. The same waiter changes nothing. */
export function changeWaiter(order: Order, waiterId: string, actor: Actor): Order {
  requireOpen(order);
  if (order.assigned_to === waiterId) return order;
  const at = instantOf(actor.now);
  return saved(
    order,
    at,
    {
      assigned_to: waiterId,
      changed_at: {
        ...order.changed_at,
        assigned_to: later(order.changed_at?.assigned_to, actor.now),
      },
    },
    [eventOf('waiter_changed', actor, at, { from: order.assigned_to, to: waiterId })],
  );
}

/** The lines of an order that stand: not voided and not replaced by a changed version. */
const standing = (order: Order): OrderLine[] => (order.lines ?? []).filter(counts);

/** The lines a merge voids that the kitchen already has: each needs `pos.void` (section 5.1 rule 2b). */
export function sentToMove(source: Order): OrderLine[] {
  return standing(source).filter((line) => line.sent_at != null);
}

export interface MergeInput {
  /** Who allowed the voids of the dishes the kitchen has, when the actor may not (a manager's PIN). */
  authorizedBy?: string | null;
  /** That manager's proof for each such line (`void`, the line id, the instant of the merge). */
  proofs?: Readonly<Record<string, string>>;
}

/** Why two orders cannot be joined, or null. Nothing is written when there is a reason. */
export function mergeBlock(source: Order, target: Order): PosError | null {
  if (source.id === target.id) return new PosError('merge_same', 'an order cannot join itself');
  if (source.status !== 'open' || target.status !== 'open') {
    return new PosError('order_not_open', 'only open orders can be joined');
  }
  if (source.location_id !== target.location_id) {
    return new PosError('merge_location', 'orders of two locations cannot be joined');
  }
  if ((source.payments ?? []).length > 0) {
    return new PosError('merge_paid', `order ${source.folio} has payments: it cannot be joined`);
  }
  // A discount's proof is for the line or order it was made for: a copy or a dropped discount
  // would carry one nobody proved, or lose one. Taking it off first needs no PIN (#169).
  if (source.discount != null || standing(source).some((line) => line.discount != null)) {
    return new PosError('merge_discounted', 'take the discounts off before joining this order');
  }
  if (source.split_mode === 'by_item' || target.split_mode === 'by_item') {
    return new PosError('merge_split', 'an order split by dish must go back to one check first');
  }
  return null;
}

/**
 * Joins `source` into `target` in one action (contract 5.3 rule 17): the source gets
 * `merged_into_order_id`, its `merged_out` event, a void on every line still on it (not prepared:
 * the dish moved) dated exactly at that event, and then is cancelled a millisecond later (the
 * merge comes first, so the server keeps what the merge moved). The target gets a copy of each
 * dish that counts, with the source line's `sent_at` (the kitchen has it already), and its
 * `merged_in` event at the same instant. Returns both orders, in that order.
 */
export function mergeOrders(
  source: Order,
  target: Order,
  actor: Actor,
  input: MergeInput = {},
): { source: Order; target: Order } {
  const block = mergeBlock(source, target);
  if (block !== null) throw block;
  const authorizedBy = input.authorizedBy ?? null;
  const proofs = input.proofs ?? {};
  const sent = sentToMove(source);
  if (authorizedBy !== null && sent.some((line) => (proofs[line.id] ?? '') === '')) {
    throw new PosError('authorization_needed', 'a manager must allow joining dishes already sent');
  }
  const at = instantOf(actor.now);
  const cancelledAt = instantOf(actor.now + 1);
  const sentIds = new Set(sent.map((line) => line.id));
  const alive = (source.lines ?? []).filter((line) => line.void == null);

  // The target's dishes go on its first check still in the split (an equal split has no
  // dish placement, a single check is the only one).
  const home = [...target.checks]
    .filter((check) => check.in_split !== false)
    .sort((a, b) => a.seq - b.seq)[0];
  if (home === undefined) throw new PosError('not_found', 'the order has no check to join into');

  const copies: OrderLine[] = standing(source).map((line) => ({
    ...line,
    id: uuidv7(actor.now),
    check_id: home.id,
    created_at: at,
    created_by: actor.by,
    device_id: actor.deviceId,
    // The proof of an open price under the floor is for the line it was made for.
    price_approval: null,
    replaces_line_id: null,
    superseded_by: null,
    void: null,
    // A source with a discount is refused (`mergeBlock`): no copy carries one.
    changed_at: { check: null, discount: null },
  }));

  const mergedSource = saved(
    source,
    at,
    {
      merged_into_order_id: target.id,
      lines: (source.lines ?? []).map((line) =>
        line.void != null || !alive.includes(line)
          ? line
          : {
              ...line,
              void: {
                at,
                by: actor.by,
                authorized_by: sentIds.has(line.id) ? authorizedBy : null,
                ...(sentIds.has(line.id) && authorizedBy !== null
                  ? { authorization_proof: proofs[line.id] ?? '' }
                  : {}),
                reason_code: 'merged',
                note: null,
                was_prepared: false,
              },
            },
      ),
      status: 'cancelled',
      cancelled_at: cancelledAt,
    },
    [
      eventOf('merged_out', actor, at, { into_order_id: target.id }),
      eventOf('cancelled', actor, cancelledAt, { reason: 'merged', into_order_id: target.id }),
    ],
  );

  const sumGuests = source.guests == null ? target.guests : (target.guests ?? 0) + source.guests;
  const guestsChange = sumGuests !== target.guests;
  const mergedTarget = saved(
    target,
    at,
    {
      lines: [...(target.lines ?? []), ...copies],
      ...(guestsChange
        ? {
            guests: sumGuests,
            changed_at: {
              ...target.changed_at,
              guests: later(target.changed_at?.guests, actor.now),
            },
          }
        : {}),
    },
    [eventOf('merged_in', actor, at, { from_order_id: source.id, line_count: copies.length })],
  );
  return { source: mergedSource, target: mergedTarget };
}
