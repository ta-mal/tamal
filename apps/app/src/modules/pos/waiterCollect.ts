import type { Location, Permission, Role } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { readState } from '../../local/orderStore';
import { localDb, useSyncState } from '../../local/store';

/**
 * #1250 (proposed): "Los meseros pueden cobrar". When the location lets its waiters collect, a
 * waiter holds `pos.pay` for the POS screens (Cobrar, the payment sheet), and nothing else: no
 * void, discount or shift. The server's push check gives the same (`Location.waiters_collect`).
 */
export function withWaiterCollect(
  held: readonly Permission[],
  role: Role,
  waitersCollect: boolean,
): readonly Permission[] {
  if (!waitersCollect || role !== 'waiter' || held.includes('pos.pay')) return held;
  return [...held, 'pos.pay'];
}

/**
 * The location's setting as the device holds it now, read again after every sync; off until
 * the first read answers.
 */
export function useWaitersCollect(): boolean {
  const { changes } = useSyncState();
  const [on, setOn] = useState(false);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => readState<Location>(db, 'location'))
      .then(
        (location) => {
          if (!stopped && location !== null) setOn(location.waiters_collect ?? false);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return on;
}
