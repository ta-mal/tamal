import type { Order } from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import { isSent } from '../orders';
import { messageOf, type OrderTarget } from '../useOrderActions';

/**
 * What a tap held before the order existed still owes the order once it is read back: the count
 * to save, or `undefined` when the order already has it (or cannot take it). A tap made while the
 * first dish was being saved is the case: the dish left without it. TM-2147: an order the screen
 * took from another tablet with no dish of its own (`adopted`) only takes the count when it has
 * none, as the first dish's write does (`addDish`): a count the other tablet set stays. A tap made
 * while a first dish was saving is still the newest tap, wherever that dish landed.
 */
export function heldGuestsToSave(
  held: number | null,
  order: Pick<Order, 'status' | 'table_id' | 'guests'>,
  adopted = false,
): number | null | undefined {
  if (order.status !== 'open' || order.table_id == null) return undefined;
  if (adopted && order.guests != null) return undefined;
  return (order.guests ?? null) === held ? undefined : held;
}

/**
 * The waiter's last tap: the count, and the order it was made on, or `null` when it was made
 * before the order existed (it is held, and saved on the order once the order is read back).
 */
export interface GuestsChoice {
  orderId: string | null;
  value: number | null;
}

/** What the chips show: see `useGuests`. */
export interface GuestsShown {
  /** `undefined`: the waiter has not tapped on this screen. */
  choice: GuestsChoice | undefined;
  /** Saves in flight. Each writes the last tap made when it started, so the last one wins. */
  saving: number;
  /**
   * The order the last finished save wrote and the guests clock it gave it: the order read
   * before that clock still shows the older count (#1176).
   */
  settled?: { orderId: string; clock: string | null } | null;
  order: Pick<Order, 'id' | 'guests' | 'changed_at'> | null;
  targetGuests: number | null;
}

/**
 * The count on the chips: the last tap while it is held, while a save of it is in flight, or
 * until the order read back carries the clock of the save that wrote it; otherwise what the
 * order has. So the chip never dips back to an older count, and a tap counts from the last one
 * (a tap in a dip counted from the old count: a "+" saved 7 again instead of 8).
 */
export function shownGuests({
  choice,
  saving,
  settled = null,
  order,
  targetGuests,
}: GuestsShown): number | null {
  if (choice !== undefined) {
    if (choice.orderId === null) return choice.value;
    if (order !== null && order.id === choice.orderId) {
      if (saving > 0) return choice.value;
      if (
        settled?.clock != null &&
        settled.orderId === order.id &&
        (order.changed_at?.guests ?? '') < settled.clock
      ) {
        return choice.value;
      }
    }
  }
  return order === null ? targetGuests : (order.guests ?? null);
}

/**
 * The optional guests of a table (#1134): the count shown on the chips, what a tap does, and
 * the target the first dish opens the order with.
 *
 * One record holds the waiter's last tap (`choice`, kept in a ref so every writer reads the
 * newest one, not the one of the render it was made in). Before the order exists a tap is held
 * and goes into the order with the first dish; after, it is saved on the order at once. A tap
 * held while the first dish was being saved is saved once the screen reads the order back, but
 * only if no later tap on the order came first: that tap already saved the newer count, and the
 * order commands run in the order they are called, so the last tap is the last write (#1185).
 */
export function useGuests(
  target: OrderTarget,
  order: Order | null,
  /** TM-2147: the order the screen took from another tablet before any dish of its own. */
  adoptedId: string | null = null,
) {
  const commands = useOrderCommands();
  const last = useRef<GuestsChoice | undefined>(undefined);
  const [choice, setChoice] = useState<GuestsChoice | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  const [settled, setSettled] = useState<NonNullable<GuestsShown['settled']> | null>(null);
  const keep = useCallback((made: GuestsChoice) => {
    last.current = made;
    setChoice(made);
  }, []);
  const guests = shownGuests({
    choice,
    saving,
    settled,
    order,
    targetGuests: target.guests ?? null,
  });
  const save = useCallback(
    (orderId: string, next: number | null) => {
      if (commands === null) return;
      setSaving((n) => n + 1);
      commands
        .setGuests(orderId, next)
        .then((saved) => {
          setSettled({ orderId, clock: saved.changed_at?.guests ?? null });
        })
        .catch((failure: unknown) => {
          setSettled(null);
          setError(messageOf(failure));
        })
        .finally(() => {
          setSaving((n) => n - 1);
        });
    },
    [commands],
  );
  const choose = useCallback(
    (next: number | null) => {
      setError(null);
      keep({ orderId: order?.id ?? null, value: next });
      if (order !== null) save(order.id, next);
    },
    [order, keep, save],
  );
  const orderId = order?.id ?? null;
  useEffect(() => {
    // The ref, not this render's state: a tap on the order shown may have come before this
    // effect ran (React runs it after the paint), and saving the held count now would undo it.
    const held = last.current;
    if (order === null || held?.orderId !== null) return;
    keep({ orderId: order.id, value: held.value });
    const owed = heldGuestsToSave(held.value, order, order.id === adoptedId);
    if (owed !== undefined) save(order.id, owed);
    // Only when the order appears: later taps go straight to the order.
  }, [orderId]);
  const dineIn = order === null ? target.tableId !== null : order.table_id != null;
  // Offered until the first send; after that the count is folded into the title.
  const offered =
    dineIn && (order === null || (order.status === 'open' && !(order.lines ?? []).some(isSent)));
  // The target the first dish opens the order with: one object while nothing changes.
  const held = choice?.orderId === null ? choice.value : undefined;
  const withGuests = useMemo<OrderTarget>(
    () => ({ ...target, guests: held === undefined ? (target.guests ?? null) : held }),
    [target, held],
  );
  return { guests, choose, offered, error, target: withGuests };
}
