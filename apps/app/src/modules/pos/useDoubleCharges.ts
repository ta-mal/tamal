import type { Order } from '@tamal/api-client';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { readClosedSince } from '../../local/queries';
import { staffNamesOf } from '../../local/shiftStore';
import { localDb, useSyncState } from '../../local/store';
import { localWrites } from '../../local/writes';
import { type DoubleChargeRow, doubleChargeRows } from './doubleChargeView';

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * TM-2151: the checks charged twice among every bill closed on this location in the last 12
 * hours (`readClosedSince`: no 30-row cap, take-outs included), read again whenever a sync or
 * this tablet changes them, and the names of the people this tablet holds.
 */
export function useDoubleCharges(): {
  rows: DoubleChargeRow[];
  names: ReadonlyMap<string, string>;
} {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [closed, setClosed] = useState<Order[]>([]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(NO_NAMES);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(async (db) => {
        // TODO: TM-2153 follow-up: `stampNow()`, the clock `closed_at` is stamped on.
        const found = await readClosedSince(db, Date.now());
        // Names only when there is something to say.
        const people = doubleChargeRows(found).length > 0 ? await staffNamesOf(db) : NO_NAMES;
        return { found, people };
      })
      .then(
        ({ found, people }) => {
          if (stopped) return;
          setClosed(found);
          setNames(people);
        },
        () => {
          // A failed read keeps what was read before; the next change reads it again.
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes, writes]);
  const rows = useMemo(() => doubleChargeRows(closed), [closed]);
  return { rows, names };
}
