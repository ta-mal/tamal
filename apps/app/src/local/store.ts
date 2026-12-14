import { useEffect, useState, useSyncExternalStore } from 'react';
import { connectivity } from '../connectivity/store';
import { openLocalDb } from '../db/open';
import type { LocalDb } from '../db/types';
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

export const localDb: () => Promise<LocalDb> = cachedOpener(openLocalDb);

export const localSync = createSyncEngine({ db: localDb, connectivity });

/**
 * Empties the local database because the tablet left its location (or never had one). A
 * database that will not open is left as it is: the next start without a pairing tries again.
 */
export function forgetLocal(): void {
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
}

/** The floor on the device, read again every time the sync changed the local data. */
export function useLocalFloor(): LocalFloor {
  const { changes: synced } = useSyncState();
  // Also when this device wrote an order: the table shows it at once.
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const changes = `${String(synced)}:${String(writes)}`;
  const [state, setState] = useState<LocalFloor>({ floor: null, failed: false });
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readFloor)
      .then(
        (floor) => {
          if (!stopped) setState({ floor, failed: false });
        },
        () => {
          if (!stopped) setState({ floor: null, failed: true });
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return state;
}

export interface LocalMenu {
  /** Null until the first read answers. */
  sections: MenuSection[] | null;
  /** False when this tab keeps the menu only in memory (another tab owns the database). */
  persistent: boolean;
}

/** The menu on the device, read again every time the sync changed the local data. */
// TODO: #697 show it only when the data on the device is the paired location's.
export function useLocalMenu(): LocalMenu {
  const { changes } = useSyncState();
  const [menu, setMenu] = useState<LocalMenu>({ sections: null, persistent: true });
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(async (db) => ({ sections: await readMenu(db), persistent: db.persistent }))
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
  }, [changes]);
  return menu;
}
