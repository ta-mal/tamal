import { useEffect, useState } from 'react';
import { useSyncState } from '../local/store';
import { type SyncStatus, syncStatus } from '../local/sync';
import { S } from '../strings';

const CHIP: Record<Exclude<SyncStatus, 'off'>, string> = {
  upToDate: 'chip chip-ok',
  syncing: 'chip chip-neutral',
  offline: 'chip chip-warn',
  update: 'chip chip-warn',
  attention: 'chip chip-warn',
};

/** A routine pull takes a moment: "Sincronizando…" shows only when one lasts longer. */
const SYNCING_AFTER_MS = 1000;

/**
 * Whether the data on the tablet is in step with the server's, in one quiet chip: "Al día",
 * "Sincronizando…", "Sin conexión" (#142). The region is always in the page, so a screen reader
 * announces what appears inside it.
 */
export function SyncNote() {
  const status = syncStatus(useSyncState());
  const [shown, setShown] = useState(status);
  useEffect(() => {
    if (status === 'syncing' && shown === 'upToDate') {
      const t = window.setTimeout(() => {
        setShown('syncing');
      }, SYNCING_AFTER_MS);
      return () => {
        window.clearTimeout(t);
      };
    }
    setShown(status);
    return undefined;
  }, [status, shown]);
  return (
    <div role="status" className="conn sync-note">
      {shown !== 'off' && <span className={CHIP[shown]}>{S.sync[shown]}</span>}
    </div>
  );
}
