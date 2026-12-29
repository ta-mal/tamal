import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Order, PinSession } from '@tamal/api-client';
import { saveSession } from './sessionOutbox';
import { connectivity } from '../connectivity/store';
import { openLocalDb } from '../db/open';
import type { LocalDb } from '../db/types';
import { forgetPrinting } from '../print/service';
import { maskStoredTexts } from './maskStored';
import { cachedOpener } from './opener';
import { type Floor, readFloor, readMenu, type MenuSection } from './queries';
import { createSyncEngine, type SyncState } from './sync';
import { localWrites } from './writes';

/**
 * The app's one local database and its sync engine. The database opens the first time someone
 * needs it; a failed open, or one whose worker crashed, is opened again at the next need
 * (`opener.ts`). `DeviceApp` starts the engine while the tablet is paired and tells it to forget
 * when it is un-paired.
 */

/**
 * Opens the database and masks the card numbers a copy stored by an older build still holds
 * (#912, once). A masking that fails leaves the database open and is tried at the next open.
 */
export async function openMasked(
  onCrash: () => void,
  open: (onCrash: () => void) => Promise<LocalDb> = openLocalDb,
): Promise<LocalDb> {
  const db = await open(onCrash);
  await maskStoredTexts(db).catch(() => undefined);
  return db;
}

export const localDb: () => Promise<LocalDb> = cachedOpener(openMasked);

export const localSync = createSyncEngine({ db: localDb, connectivity });

/**
 * Writes a PIN session down so the next push carries it (#168). A write that fails is not
 * thrown: the person still works, but what they sell is held `identity_unverified` on the
 * server until an owner or admin clears it (the flag does not lift when a session arrives
 * later), so no sale is lost, only held.
 */
export async function rememberSession(session: PinSession): Promise<void> {
  try {
    await saveSession(await localDb(), session, Date.now());
  } catch {
    // see above
  }
}

const leaving = new Set<() => void>();

/**
 * TM-1563: told first, each time the tablet leaves its location (`forgetLocal`), so what a screen
 * kept about that location ("Listo: se subieron N pedidos") ends before a new pairing starts.
 */
export function onForget(listener: () => void): () => void {
  leaving.add(listener);
  return () => {
    leaving.delete(listener);
  };
}

/**
 * Empties the local database because the tablet left its location (or never had one). A
 * database that will not open is left as it is: the next start without a pairing tries again.
 */
export function forgetLocal(): void {
  // TM-1568: a screen's listener that throws never keeps the location's printers or data here.
  for (const listener of leaving) {
    try {
      listener();
    } catch {
      // that screen's own trouble; the leaving goes on
    }
  }
  lastFloor = null;
  // The printers and the tickets waiting for them belong to the location too.
  forgetPrinting();
  localSync.forget().catch(() => undefined);
}

export function useSyncState(): SyncState {
  return useSyncExternalStore(localSync.subscribe, localSync.getState);
}

export interface LocalFloor {
  /** Null until the first read answers. */
  floor: Floor | null;
  /** True when the read failed (the database would not open): nothing to show yet. */
  failed: boolean;
  /**
   * True when `floor` is a read of the data as it is now: the last sync change and the last write
   * of this device are both in it (TM-2025). While a read is on its way the floor is about to
   * move (a table another device opened, a takeout gone), and a tap on a tile in that moment
   * presses it and releases on the one that moved under the pointer.
   */
  current: boolean;
}

/** The last floor read, kept for `peekFloorOrder`. */
let lastFloor: Floor | null = null;

/**
 * An open order as the floor last showed it, or null (TM-1346). The order screen draws its
 * header from it while the order's own read is still on its way, so the header's buttons are in
 * their final place from the first frame. Only for what is drawn, never for a write.
 */
export function peekFloorOrder(orderId: string): Order | null {
  if (lastFloor === null) return null;
  for (const each of lastFloor.elsewhere) if (each.id === orderId) return each;
  for (const area of lastFloor.areas) {
    for (const entry of area.tables) {
      for (const each of entry.orders) if (each.id === orderId) return each;
    }
  }
  return null;
}

/** True once a floor was read on this device: a screen that mounts later reads it again at once. */
export function hasSeenFloor(): boolean {
  return lastFloor !== null;
}

/** The floor on the device, read again every time the sync changed the local data. */
export function useLocalFloor(): LocalFloor {
  const { changes: synced, hasSnapshot } = useSyncState();
  // Also when this device wrote an order: the table shows it at once.
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const changes = `${String(synced)}:${String(writes)}`;
  const [state, setState] = useState<{ floor: Floor | null; failed: boolean; read: string }>({
    floor: null,
    failed: false,
    read: '',
  });
  const readKey = `${changes}:${String(hasSnapshot)}`;
  useEffect(() => {
    let stopped = false;
    void localDb()
      // The device holds another location's data (an emptying that failed): no floor of it (#697).
      .then((db) => (hasSnapshot === false ? NO_FLOOR : readFloor(db)))
      .then(
        (floor) => {
          lastFloor = floor;
          if (!stopped) setState({ floor, failed: false, read: readKey });
        },
        () => {
          if (!stopped) setState({ floor: null, failed: true, read: readKey });
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes, hasSnapshot, readKey]);
  return { floor: state.floor, failed: state.failed, current: state.read === readKey };
}

const NO_FLOOR: Floor = { areas: [], elsewhere: [], names: {}, waiters: [] };

export interface LocalMenu {
  /** Null until the first read answers. */
  sections: MenuSection[] | null;
  /** False when this tab keeps the menu only in memory (another tab owns the database). */
  persistent: boolean;
}

/** The menu on the device, read again every time the sync changed the local data. */
export function useLocalMenu(): LocalMenu {
  const { changes, hasSnapshot } = useSyncState();
  const [menu, setMenu] = useState<LocalMenu>({ sections: null, persistent: true });
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(async (db) => ({
        // Another location's data (an emptying that failed) is not shown (#697).
        sections: hasSnapshot === false ? [] : await readMenu(db),
        persistent: db.persistent,
      }))
      .then(
        (next) => {
          if (!stopped) setMenu(next);
        },
        () => {
          // No database (it would not open, or is from a newer app): nothing to show yet.
          if (!stopped) setMenu({ sections: [], persistent: true });
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes, hasSnapshot]);
  return menu;
}
