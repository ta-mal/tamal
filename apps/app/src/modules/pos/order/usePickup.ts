import type { Order } from '@tamal/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import { messageOf, type OrderTarget } from '../useOrderActions';

/**
 * "¿Para cuándo?" of a take-out (#1649, proposed, recommended default "para-cuando"): the time
 * the guest comes, on this tablet's clock (ISO), or null for "Ahora".
 *
 * Before the order exists a choice is held and goes onto the order when it appears (the first
 * dish), as the name does (`useOrderName`); after, it is saved on the order at once, with its
 * own clock (`changed_at.pickup`). It never blocks a send or a payment: a refused choice only
 * shows its message.
 */
export function usePickup(target: OrderTarget, order: Order | null) {
  const commands = useOrderCommands();
  /** `undefined`: nothing chosen before the order existed. */
  const heldRef = useRef<string | null | undefined>(undefined);
  const [held, setHeld] = useState<string | null | undefined>(undefined);
  /** What the chips show while a save is in flight (`undefined`: the order's own). */
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const saves = useRef(0);
  /** A save that landed while the order on screen still had the old time: cleared when it moves. */
  const landed = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const shownAt = order?.pickup_at ?? null;
  const shownRef = useRef(shownAt);
  shownRef.current = shownAt;

  const save = useCallback(
    (orderId: string, next: string | null) => {
      if (commands === null) return;
      const mine = ++saves.current;
      landed.current = false;
      setPending(next);
      commands
        .setPickup(orderId, next)
        .then(
          () => {
            if (saves.current !== mine) return;
            // The order read back may come a render later: until then the chip keeps the choice,
            // or it would show the old time for a moment.
            if (sameMoment(shownRef.current, next)) setPending(undefined);
            else landed.current = true;
          },
          (failure: unknown) => {
            setError(messageOf(failure));
            if (saves.current === mine) setPending(undefined);
          },
        )
        .catch(() => undefined);
    },
    [commands],
  );

  useEffect(() => {
    if (!landed.current) return;
    landed.current = false;
    setPending(undefined);
  }, [shownAt]);

  const choose = useCallback(
    (next: string | null) => {
      setError(null);
      if (order === null) {
        heldRef.current = next;
        setHeld(next);
      } else {
        save(order.id, next);
      }
    },
    [order, save],
  );

  const orderId = order?.id ?? null;
  useEffect(() => {
    // The ref, not this render's state: chosen before the order existed, still owed to it.
    const owed = heldRef.current;
    if (order === null || owed === undefined) return;
    heldRef.current = undefined;
    setHeld(undefined);
    if (order.status === 'open' && order.table_id == null && (order.pickup_at ?? null) !== owed) {
      save(order.id, owed);
    }
    // Only when the order appears: later choices go straight to the order.
  }, [orderId]);

  const pickupAt =
    order === null
      ? held !== undefined
        ? held
        : null
      : pending !== undefined
        ? pending
        : (order.pickup_at ?? null);
  // Chips are for an open take-out: no table, and not a quick sale at the counter.
  const offered =
    order === null
      ? target.tableId === null && target.channel !== 'counter'
      : order.table_id == null && order.channel === 'takeout' && order.status === 'open';
  return { pickupAt, choose, offered, error };
}

/** One instant however it is written ("…:00Z" and "…:00.000Z"); null is "Ahora". */
function sameMoment(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return a === b || Date.parse(a) === Date.parse(b);
}
