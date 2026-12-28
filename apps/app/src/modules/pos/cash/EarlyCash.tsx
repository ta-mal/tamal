import { useEffect, useState, useSyncExternalStore } from 'react';
import { type EarlyCash, readEarlyCash } from '../../../local/drawerState';
import { staffNamesOf } from '../../../local/shiftStore';
import { localDb, useSyncState } from '../../../local/store';
import { localWrites } from '../../../local/writes';
import { formatCentavos, S } from '../../../strings';

const T = S.pos.cash;

/**
 * #1954 (proposed, recommended default "caja-cerrada", waiter loop r83): the cash this tablet
 * charged into another register's open drawer before opening its own. That drawer's corte
 * counts it (contract 03 section 5.5, the #1250 hand-in line), so it is not in this drawer's
 * count: Caja says how much and whose drawer it goes to, before and after the opening.
 */
export function EarlyCashNote({
  rows,
  names,
}: {
  rows: readonly EarlyCash[];
  names: ReadonlyMap<string, string>;
}) {
  if (rows.length === 0) return null;
  return (
    <ul className="cash-early" data-testid="cash-early">
      {rows.map((row) => (
        <li key={row.shiftId} className="alert alert-warning" role="status">
          <strong>{T.earlyCash(formatCentavos(row.amount))}</strong>{' '}
          <span>{T.earlyCashWhere(names.get(row.openedBy) ?? null)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The note, read from this tablet's orders again when a sync or a write changed them. */
export function EarlyCashRow({ deviceId }: { deviceId: string | null }) {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [read, setRead] = useState<{
    rows: EarlyCash[];
    names: ReadonlyMap<string, string>;
  } | null>(null);
  useEffect(() => {
    if (deviceId === null) return undefined;
    let stopped = false;
    void localDb()
      .then(async (db) => ({
        rows: await readEarlyCash(db, deviceId),
        names: await staffNamesOf(db),
      }))
      .then(
        (found) => {
          if (!stopped) setRead(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [deviceId, changes, writes]);
  if (read === null) return null;
  return <EarlyCashNote rows={read.rows} names={read.names} />;
}
