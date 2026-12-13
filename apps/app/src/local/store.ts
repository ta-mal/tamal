import { useEffect, useState, useSyncExternalStore } from 'react';
import { connectivity } from '../connectivity/store';
import { openLocalDb } from '../db/open';
import type { LocalDb } from '../db/types';
import { readMenu, type MenuSection } from './queries';
import { createSyncEngine, type SyncState } from './sync';

/**
 * The app's one local database and its sync engine. The database opens the first time someone
 * needs it; a failed open is tried again at the next need. `DeviceApp` starts the engine while
 * the tablet is paired and tells it to forget when it is un-paired.
 */

let opened: Promise<LocalDb> | null = null;

export function localDb(): Promise<LocalDb> {
  opened ??= openLocalDb().catch((error: unknown) => {
    opened = null;
    throw error;
  });
  return opened;
}

export const localSync = createSyncEngine({ db: localDb, connectivity });

export function useSyncState(): SyncState {
  return useSyncExternalStore(localSync.subscribe, localSync.getState);
}

export interface LocalMenu {
  /** Null until the first read answers. */
  sections: MenuSection[] | null;
  /** False when this tab keeps the menu only in memory (another tab owns the database). */
  persistent: boolean;
}

/** The menu on the device, read again every time the sync changed the local data. */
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
          if (!stopped) setMenu({ sections: [], persistent: false });
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return menu;
}
