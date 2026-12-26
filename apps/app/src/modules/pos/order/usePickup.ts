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
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(
    (orderId: string, next: string | null) => {
      if (commands === null) return;
      const mine = ++saves.current;
      setPending(next);
      commands
        .setPickup(orderId, next)
        .catch((failure: unknown) => {
          setError(messageOf(failure));
        })
        .finally(() => {
          if (saves.current === mine) setPending(undefined);
        });
    },
    [commands],
  );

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
