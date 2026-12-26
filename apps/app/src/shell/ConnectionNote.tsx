import { connectionStatus } from '../connectivity/connectivity';
import { useConnectivity } from '../connectivity/store';
import { S } from '../strings';

/**
 * Whether the app reaches the server, from the connectivity store, in one quiet chip.
 *
 * - `tablet`: "Con internet" once the server answered, "Sin internet: la tablet sigue
 *   funcionando." when it does not (the POS keeps working).
 * - the manager's side: nothing while all is well; a warning when there is no network or the
 *   server does not answer.
 *
 * The region is always in the page, so a screen reader announces what appears inside it.
 */
export function ConnectionNote({ tablet }: { tablet: boolean }) {
  const state = useConnectivity();
  const status = connectionStatus(state);
  let chip = null;
  // TODO: #1568 one "Sin internet" chip on Mesas: this one or SyncNote's, not both.
  if (tablet) {
    if (status !== 'online') chip = <span className="chip chip-warn">{S.home.offline}</span>;
    else if (state.api === 'reachable') {
      chip = <span className="chip chip-ok">{S.home.online}</span>;
    }
  } else if (status !== 'online') {
    chip = (
      <span className="chip chip-warn">
        {status === 'offline' ? S.shell.offline : S.shell.serverUnreachable}
      </span>
    );
  }
  return (
    <div role="status" className="conn">
      {chip}
    </div>
  );
}
