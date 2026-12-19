import type { Order } from '@tamal/api-client';
import { useCallback, useMemo, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import { isSent } from '../orders';
import { messageOf, type OrderTarget } from '../useOrderActions';

/**
 * The optional guests of a table (#1134): the count shown on the chips, what a tap does, and
 * the target the first dish opens the order with. Before the order exists a tap is held here
 * and goes into the order with the first dish; after, it is saved on the order.
 */
export function useGuests(target: OrderTarget, order: Order | null) {
  const commands = useOrderCommands();
  const [held, setHeld] = useState<number | null>(target.guests ?? null);
  const [error, setError] = useState<string | null>(null);
  const guests = order === null ? held : (order.guests ?? null);
  const choose = useCallback(
    (next: number | null) => {
      setError(null);
      if (order === null) {
        setHeld(next);
        return;
      }
      commands?.setGuests(order.id, next).catch((failure: unknown) => {
        setError(messageOf(failure));
      });
    },
    [commands, order],
  );
  const dineIn = order === null ? target.tableId !== null : order.table_id != null;
  // Offered until the first send; after that the count is folded into the title.
  const offered =
    dineIn && (order === null || (order.status === 'open' && !(order.lines ?? []).some(isSent)));
  // The target the first dish opens the order with: one object while nothing changes.
  const withGuests = useMemo<OrderTarget>(() => ({ ...target, guests: held }), [target, held]);
  return { guests, choose, offered, error, target: withGuests };
}
