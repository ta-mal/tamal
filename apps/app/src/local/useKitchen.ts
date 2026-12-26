import type { Order } from '@tamal/api-client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { readKitchenOrders, readKitchenStaff, readWeightItems } from './queries';
import { localDb, useSyncState } from './store';
import { localWrites } from './writes';

export interface LocalKitchen {
  /** Null until the first read answers. */
  orders: Order[] | null;
  weightItems: ReadonlySet<string>;
  /** #1571: who holds `pos.kitchen` in the staff list, read with the orders. */
  kitchen: ReadonlySet<string>;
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
    kitchen: new Set(),
    failed: false,
  });
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(async (db) =>
        hasSnapshot === false
          ? { orders: [], weightItems: new Set<string>(), kitchen: new Set<string>() }
          : {
              orders: await readKitchenOrders(db, Date.now()),
              weightItems: await readWeightItems(db),
              kitchen: await readKitchenStaff(db),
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

/**
 * #1571: who holds `pos.kitchen` in this tablet's staff list (the server's permissions), read
 * again after each sync. Empty until the first read answers: nothing reads "Revisado" meanwhile.
 */
export function useKitchenStaff(): ReadonlySet<string> {
  const { changes, hasSnapshot } = useSyncState();
  const [kitchen, setKitchen] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let stopped = false;
    if (hasSnapshot !== false) {
      void localDb()
        .then(readKitchenStaff)
        .then(
          (found) => {
            if (!stopped) setKitchen(found);
          },
          // A failed read keeps what was read before; the next sync reads it again.
          () => undefined,
        );
    }
    return () => {
      stopped = true;
    };
  }, [changes, hasSnapshot]);
  return kitchen;
}
