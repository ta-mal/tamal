import type { Order } from '@tamal/api-client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { readKitchenOrders, readWeightItems } from './queries';
import { localDb, useSyncState } from './store';
import { localWrites } from './writes';

export interface LocalKitchen {
  /** Null until the first read answers. */
  orders: Order[] | null;
  weightItems: ReadonlySet<string>;
  failed: boolean;
}

/** The orders a Cocina screen shows tickets from, read again when a sync or a write changed them. */
export function useKitchenOrders(): LocalKitchen {
  const { changes: synced, hasSnapshot } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const changes = `${String(synced)}:${String(writes)}`;
  const [state, setState] = useState<LocalKitchen>({
    orders: null,
    weightItems: new Set(),
    failed: false,
  });
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(async (db) =>
        hasSnapshot === false
          ? { orders: [], weightItems: new Set<string>() }
          : {
              orders: await readKitchenOrders(db, Date.now()),
              weightItems: await readWeightItems(db),
            },
      )
      .then(
        (found) => {
          if (!stopped) setState({ ...found, failed: false });
        },
        () => {
          if (!stopped) setState((old) => ({ ...old, failed: true }));
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes, hasSnapshot]);
  return state;
}
