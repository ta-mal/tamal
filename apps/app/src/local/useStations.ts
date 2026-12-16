import type { Station } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { readStations } from './queries';
import { localDb, useSyncState } from './store';

/** The stations of this tablet's location, read again when a sync changed the local data. */
export function useStations(): readonly Station[] {
  const { changes } = useSyncState();
  const [stations, setStations] = useState<readonly Station[]>([]);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readStations)
      .then(
        (found) => {
          if (!stopped) setStations(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return stations;
}
