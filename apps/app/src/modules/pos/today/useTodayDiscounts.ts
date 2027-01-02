import { useEffect, useState, useSyncExternalStore } from 'react';
import { localDb, useSyncState } from '../../../local/store';
import { readTodayDiscounts, type TodayGiven } from '../../../local/todayDiscounts';
import { localWrites } from '../../../local/writes';

/**
 * TM-2345: the day's discounts and courtesies from the tablet's own database, read again when it
 * syncs or writes; null until read (or when it cannot be), which only leaves the line out.
 */
export function useTodayDiscounts(enabled: boolean): TodayGiven | null {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [given, setGiven] = useState<TodayGiven | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    void localDb()
      .then((db) => readTodayDiscounts(db))
      .then(
        (found) => {
          if (!stopped) setGiven(found);
        },
        () => {
          if (!stopped) setGiven(null);
        },
      );
    return () => {
      stopped = true;
    };
  }, [enabled, changes, writes]);
  return enabled ? given : null;
}
