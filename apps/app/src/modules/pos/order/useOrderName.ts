import type { Order } from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import { cleanName } from '../../../local/orderDocs';
import { messageOf, type OrderTarget } from '../useOrderActions';

/**
 * The optional name of an order with no table (#1246, proposed, recommended default): what the
 * chip shows, what choosing a name does, and the target the first dish opens the order with.
 *
 * Before the order exists a name is held and goes into the order with the first dish; after, it
 * is saved on the order at once (its own clock, `changed_at.name`). A name said while the first
 * dish was being saved is saved once the screen reads the order back. The name never blocks a
 * send or a payment: a refused name only shows its message.
 */
export function useOrderName(target: OrderTarget, order: Order | null) {
  const commands = useOrderCommands();
  /** `undefined`: nothing said before the order existed. */
  const heldRef = useRef<string | null | undefined>(undefined);
  const [held, setHeld] = useState<string | null | undefined>(undefined);
  /** What the chip shows while a save of it is in flight (`undefined`: the order's own). */
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const saves = useRef(0);
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(
    (orderId: string, next: string | null) => {
      if (commands === null) return;
      const mine = ++saves.current;
      setPending(next);
      commands
        .setName(orderId, next)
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
      let clean: string | null;
      try {
        clean = cleanName(next);
      } catch (failure) {
        setError(messageOf(failure));
        return;
      }
      if (order === null) {
        heldRef.current = clean;
        setHeld(clean);
      } else {
        save(order.id, clean);
      }
    },
    [order, save],
  );

  const orderId = order?.id ?? null;
  useEffect(() => {
    // The ref, not this render's state: said before the order existed, still owed to it.
    const owed = heldRef.current;
    if (order === null || owed === undefined) return;
    heldRef.current = undefined;
    setHeld(undefined);
    if (order.status === 'open' && order.table_id == null && (order.name ?? null) !== owed) {
      save(order.id, owed);
    }
    // Only when the order appears: later choices go straight to the order.
  }, [orderId]);

  const name =
    order === null
      ? held !== undefined
        ? held
        : (target.name ?? null)
      : pending !== undefined
        ? pending
        : (order.name ?? null);
  // The chip is for an open order with no table.
  const offered =
    order === null ? target.tableId === null : order.table_id == null && order.status === 'open';
  // The target the first dish opens the order with: one object while nothing changes.
  const withName = useMemo<OrderTarget>(
    () => ({ ...target, name: held === undefined ? (target.name ?? null) : held }),
    [target, held],
  );
  return { name, choose, offered, error, target: withName };
}
