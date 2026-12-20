import type { Order } from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import { isSent } from '../orders';
import { messageOf, type OrderTarget } from '../useOrderActions';

/**
 * What a tap held before the order existed still owes the order once it is read back: the count
 * to save, or `undefined` when the order already has it (or cannot take it). A tap made while the
 * first dish was being saved is the case: the dish left without it.
 */
export function heldGuestsToSave(
  held: number | null,
  order: Pick<Order, 'status' | 'table_id' | 'guests'>,
): number | null | undefined {
  if (order.status !== 'open' || order.table_id == null) return undefined;
  return (order.guests ?? null) === held ? undefined : held;
}

/** What the chips show: see `useGuests`. */
export interface GuestsShown {
  /**
   * The count the last finished save wrote and the guests clock it gave the order: the order read
   * before that clock still shows the older count (#1176).
   */
  settled?: { orderId: string; value: number | null; clock: string | null } | null;
  /** Saves in flight (from a tap or a held count) and the count the last of them writes. */
  writing: { count: number; value: number | null };
  /** `undefined`: the waiter has not tapped before the order existed. */
  held: number | null | undefined;
  order: Pick<Order, 'id' | 'guests' | 'changed_at'> | null;
  targetGuests: number | null;
}

/**
 * The count on the chips: the last tap while its save is in flight or still held, so the chip
 * never dips back to the order's older count before the order is read back (a tap made in that
 * dip counted from nothing and was lost), and the last saved count until the order read back
 * carries its clock; otherwise what the order has.
 */
export function shownGuests({
  writing,
  held,
  order,
  targetGuests,
  settled = null,
}: GuestsShown): number | null {
  if (writing.count > 0) return writing.value;
  if (held !== undefined) return held;
  // The save finished but the screen still holds the order from before it: a tap in that gap
  // counted from the old count (a "+" saved 7 again instead of 8).
  if (
    settled?.clock != null &&
    order !== null &&
    order.id === settled.orderId &&
    (order.changed_at?.guests ?? '') < settled.clock
  ) {
    return settled.value;
  }
  return order === null ? targetGuests : (order.guests ?? null);
}

/**
 * The optional guests of a table (#1134): the count shown on the chips, what a tap does, and
 * the target the first dish opens the order with. Before the order exists a tap is held and
 * goes into the order with the first dish; after, it is saved on the order. A tap made while
 * the first dish is being saved (held, but the dish already left without it) is saved on the
 * order as soon as the screen reads the order back.
 */
export function useGuests(target: OrderTarget, order: Order | null) {
  const commands = useOrderCommands();
  // `undefined`: the waiter has not tapped, the target's count stands.
  const [held, setHeld] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState<GuestsShown['writing']>({ count: 0, value: null });
  const [settled, setSettled] = useState<NonNullable<GuestsShown['settled']> | null>(null);
  const guests = shownGuests({
    writing,
    held,
    order,
    settled,
    targetGuests: target.guests ?? null,
  });
  const save = useCallback(
    (orderId: string, next: number | null) => {
      if (commands === null) return;
      setWriting((w) => ({ count: w.count + 1, value: next }));
      commands
        .setGuests(orderId, next)
        .then((saved) => {
          setSettled({ orderId, value: next, clock: saved.changed_at?.guests ?? null });
        })
        .catch((failure: unknown) => {
          setSettled(null);
          setError(messageOf(failure));
        })
        .finally(() => {
          setWriting((w) => ({ ...w, count: w.count - 1 }));
        });
    },
    [commands],
  );
  const choose = useCallback(
    (next: number | null) => {
      setError(null);
      if (order === null) {
        setHeld(next);
        return;
      }
      save(order.id, next);
    },
    [order, save],
  );
  const orderId = order?.id ?? null;
  useEffect(() => {
    if (order === null || held === undefined) return;
    setHeld(undefined);
    const owed = heldGuestsToSave(held, order);
    if (owed !== undefined) save(order.id, owed);
    // Only when the order appears: later taps go straight to the order.
  }, [orderId]);
  const dineIn = order === null ? target.tableId !== null : order.table_id != null;
  // Offered until the first send; after that the count is folded into the title.
  const offered =
    dineIn && (order === null || (order.status === 'open' && !(order.lines ?? []).some(isSent)));
  // The target the first dish opens the order with: one object while nothing changes.
  const withGuests = useMemo<OrderTarget>(
    () => ({ ...target, guests: held === undefined ? (target.guests ?? null) : held }),
    [target, held],
  );
  return { guests, choose, offered, error, target: withGuests };
}
