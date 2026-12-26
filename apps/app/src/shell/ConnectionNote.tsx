import { type ConnectivityState, connectionStatus } from '../connectivity/connectivity';
import { useConnectivity } from '../connectivity/store';
import { useSyncState } from '../local/store';
import { type SyncStatus, syncStatus } from '../local/sync';
import { S } from '../strings';

/**
 * The tablet's chip: "Con internet" once the server answered, "Sin internet: la tablet sigue
 * funcionando." when it does not, nothing before the first answer. TM-1568 (design 9, one sync
 * chip): nothing while the sync chip beside it already says "Sin internet · se guarda aquí".
 */
export function tabletChip(
  state: ConnectivityState,
  sync: SyncStatus,
): 'offline' | 'online' | null {
  if (connectionStatus(state) !== 'online') return sync === 'offline' ? null : 'offline';
  return state.api === 'reachable' ? 'online' : null;
}

/**
 * Whether the app reaches the server, from the connectivity store, in one quiet chip.
 *
 * - `tablet`: `tabletChip` (the POS keeps working).
 * - the manager's side: nothing while all is well; a warning when there is no network or the
 *   server does not answer.
 *
 * The region is always in the page, so a screen reader announces what appears inside it.
 */
export function ConnectionNote({ tablet }: { tablet: boolean }) {
  const state = useConnectivity();
  const sync = syncStatus(useSyncState());
  const status = connectionStatus(state);
  let chip = null;
  if (tablet) {
    const word = tabletChip(state, sync);
    if (word === 'offline') chip = <span className="chip chip-warn">{S.home.offline}</span>;
    else if (word === 'online') chip = <span className="chip chip-ok">{S.home.online}</span>;
  } else if (status !== 'online') {
    chip = (
      <span className="chip chip-warn">
        {status === 'offline' ? S.shell.offline : S.shell.serverUnreachable}
      </span>
    );
  }
  return (
    <div role="status" className={tablet ? 'conn conn-link' : 'conn'}>
      {chip}
    </div>
  );
}
