import { useEffect, useState, useSyncExternalStore } from 'react';
import { type MyShift, readMyShift } from './myShift';
import { localDb, useSyncState } from './store';
import { localWrites } from './writes';

/**
 * One waiter's shift (#1245), read again whenever a sync changed the local data or this device
 * wrote an order, so a table that was paid or handed over leaves the list at once.
 * Null until the first read answers; `failed` when the database would not open.
 */
export function useMyShift(staffId: string): { shift: MyShift | null; failed: boolean } {
  const { changes: synced } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [state, setState] = useState<{ shift: MyShift | null; failed: boolean }>({
    shift: null,
    failed: false,
  });
  const changes = `${String(synced)}:${String(writes)}`;
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => readMyShift(db, staffId))
      .then(
        (shift) => {
          if (!stopped) setState({ shift, failed: false });
        },
        () => {
          if (!stopped) setState({ shift: null, failed: true });
        },
      );
    return () => {
      stopped = true;
    };
  }, [staffId, changes]);
  return state;
}
