import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useServices } from '../app/services';
import { connectionStatus } from '../connectivity/connectivity';
import { useConnectionStatus } from '../connectivity/useConnectivity';
import { q } from '../local/index';
import { localQuery, useLastingSync, useSync } from '../local/react';
import { es } from '../strings';
import { Icon } from '../ui/Icon';

/** How long "Conexión restablecida" stays before the bar goes away. */
const RESTORED_MS = 3000;

/**
 * How many changes are saved on this device and not confirmed by the server yet. Only asked
 * on a device that uses the POS data: nobody else ever opens the local database.
 */
function usePendingChanges(): number {
  const { local } = useServices();
  const { active } = useSync();
  const outbox = useQuery({ ...localQuery(local, q.outbox()), enabled: active });
  return active ? (outbox.data?.count ?? 0) : 0;
}

/**
 * The connection bar: calm, always in the same place (above the screen's title), and only
 * there when there is something to say. No network, or a server that does not answer, and
 * for a moment the good news that it is back.
 *
 * On a device that sells, it also speaks for the data on it: "Sincronizando…" when the
 * device is fetching its menu or catching up (never for the quick pull of every few
 * seconds), how many changes are saved here while there is no way to send them, and the two
 * things only a person can fix: an app that is too old, a device that was un-paired.
 */
export function ConnectionBanner() {
  const { connectivity } = useServices();
  const status = useConnectionStatus();
  const sync = useSync();
  const syncing = useLastingSync();
  const pending = usePendingChanges();
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    let last = connectionStatus(connectivity.getState());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = connectivity.subscribe(() => {
      const now = connectionStatus(connectivity.getState());
      clearTimeout(timer);
      if (now === 'online' && last !== 'online') {
        setRestored(true);
        timer = setTimeout(() => {
          setRestored(false);
        }, RESTORED_MS);
      } else {
        setRestored(false);
      }
      last = now;
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [connectivity]);

  const waiting = pending > 0 ? es.connection.pending(pending) : null;
  const online = status === 'online';

  // The region is always in the page, so a screen reader announces what appears inside it.
  return (
    <div role="status" className="conn-region">
      {status === 'offline' && (
        <div className="conn conn-warn">
          <Icon name="cloudOff" />
          <span>
            <b>{es.connection.offline}</b> {waiting ?? es.connection.offlineDetail}
          </span>
        </div>
      )}
      {status === 'serverUnreachable' && (
        <div className="conn conn-warn">
          <Icon name="cloudOff" />
          <span>
            <b>{es.connection.serverUnreachable}</b>{' '}
            {waiting ?? es.connection.serverUnreachableDetail}
          </span>
          <button type="button" className="conn-action" onClick={connectivity.checkNow}>
            {es.connection.retry}
          </button>
        </div>
      )}
      {online && sync.problem === 'upgradeRequired' && (
        <div className="conn conn-warn">
          <Icon name="alert" />
          <span>
            <b>{es.connection.upgradeRequired}</b> {es.connection.upgradeRequiredDetail}
          </span>
        </div>
      )}
      {online && sync.problem === 'unauthenticated' && (
        <div className="conn conn-warn">
          <Icon name="alert" />
          <span>
            <b>{es.connection.notPaired}</b> {es.connection.notPairedDetail}
          </span>
        </div>
      )}
      {online && syncing && sync.problem === null && (
        <div className="conn conn-sync">
          <Icon name="pulse" />
          <span>
            {sync.hasSnapshot === true ? es.connection.syncing : es.connection.syncingFirst}
          </span>
        </div>
      )}
      {online && restored && !syncing && (
        <div className="conn conn-ok">
          <Icon name="check" />
          <span>{es.connection.restored}</span>
        </div>
      )}
    </div>
  );
}

/** "En línea", quietly, in a screen's header. Shown from a tablet up, where there is room. */
export function OnlineDot() {
  const status = useConnectionStatus();
  if (status !== 'online') return null;
  return <span className="online-dot">{es.connection.online}</span>;
}
