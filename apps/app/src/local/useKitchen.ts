import type { Order } from '@tamal/api-client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { KitchenStaff } from '../modules/pos/order/allergy';
import {
  readKitchenOrders,
  readKitchenStaff,
  readOffMenuItems,
  readSoldOutItems,
  readStaffNames,
  readWeightItems,
} from './queries';
import { onServerClock } from './serverClock';
import { localDb, useSyncState } from './store';
import { localWrites } from './writes';

export interface LocalKitchen {
  /** Null until the first read answers. */
  orders: Order[] | null;
  weightItems: ReadonlySet<string>;
  /** #1930: the ids of the menu's off-menu items: their lines say "Fuera de menú". */
  offMenuItems: ReadonlySet<string>;
  /** #1626: the dishes agotado on this tablet's menu now. */
  soldOutItems: ReadonlySet<string>;
  /** #1571: the staff list with who holds `pos.kitchen`, read with the orders. */
  kitchen: KitchenStaff;
  /** #1580: each person's name, for an event a manager may vouch for. */
  names: ReadonlyMap<string, string>;
  failed: boolean;
  /** This device's write count when the read that gave `orders` was asked for: it shows every write up to it. */
  readAt: number;
}

/** The orders a Cocina screen shows tickets from, read again when a sync or a write changed them. */
export function useKitchenOrders(): LocalKitchen {
  const { changes: synced, hasSnapshot } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const changes = `${String(synced)}:${String(writes)}`;
  const [state, setState] = useState<LocalKitchen>({
    orders: null,
    weightItems: new Set(),
    offMenuItems: new Set(),
    soldOutItems: new Set(),
    kitchen: new Map(),
    names: new Map(),
    failed: false,
    readAt: 0,
  });
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(async (db) =>
        hasSnapshot === false
          ? {
              orders: [],
              weightItems: new Set<string>(),
              offMenuItems: new Set<string>(),
              soldOutItems: new Set<string>(),
              kitchen: new Map<string, boolean>(),
              names: new Map<string, string>(),
            }
          : {
              // TM-2153: the window is read on the server's clock, which the orders are stamped on
              orders: await readKitchenOrders(db, onServerClock(Date.now())),
              weightItems: await readWeightItems(db),
              offMenuItems: await readOffMenuItems(db),
              soldOutItems: await readSoldOutItems(db),
              kitchen: await readKitchenStaff(db),
              names: await readStaffNames(db),
            },
      )
      .then(
        (found) => {
          if (!stopped) setState({ ...found, failed: false, readAt: writes });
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
 * The last staff list read: an order screen that opens starts from it, so "Revisado por cocina"
 * does not pop in a moment later. The first read of the app starts empty (the safe side).
 */
let lastKitchen: KitchenStaff = new Map();

/**
 * #1571: this tablet's staff list with who holds `pos.kitchen` (the server's permissions), read
 * again after each sync.
 */
export function useKitchenStaff(): KitchenStaff {
  const { changes, hasSnapshot } = useSyncState();
  const [kitchen, setKitchen] = useState<KitchenStaff>(() => lastKitchen);
  useEffect(() => {
    let stopped = false;
    if (hasSnapshot === false) {
      // No snapshot (a tablet unpaired or moved): no list, so nothing reads "Revisado".
      lastKitchen = new Map();
      setKitchen(lastKitchen);
    } else {
      void localDb()
        .then(readKitchenStaff)
        .then(
          (found) => {
            lastKitchen = found;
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
