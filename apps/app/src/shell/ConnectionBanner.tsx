import { useEffect, useRef, useState } from 'react';
import { useServices } from '../app/services';
import { connectionStatus } from '../connectivity/connectivity';
import { useConnectionStatus } from '../connectivity/useConnectivity';
import { useLastingSync, useOutboxStatus, useSync } from '../local/react';
import { es } from '../strings';
import { Icon } from '../ui/Icon';
import { OutboxBar, OutboxSaved, OutboxSee } from './OutboxStatus';

/** How long "Conexión restablecida" stays before the bar goes away. */
const RESTORED_MS = 3000;

/**
 * The connection bar: calm, always in the same place (above the screen's title), and only
 * there when there is something to say. No network, or a server that does not answer, and
 * for a moment the good news that it is back.
 *
 * On a device that sells, it also speaks for the data on it: "Sincronizando…" when the
 * device is fetching its menu or catching up (never for the quick pull of every few
 * seconds), how many changes are saved here while there is no way to send them, and the two
 * things only a person can fix: an app that is too old, a device that was un-paired. What
 * the outbox has to say while the server can be reached is its own line (`OutboxBar`).
 */
export function ConnectionBanner() {
  const { connectivity } = useServices();
  const status = useConnectionStatus();
  const sync = useSync();
  const syncing = useLastingSync();
  const pending = useOutboxStatus().waiting;
  const [restored, setRestored] = useState(false);
  // With changes waiting, the good news of a connection that is back is theirs to give:
  // "Todo enviado" (`OutboxBar`), once they have gone.
  const holding = useRef(false);
  useEffect(() => {
    holding.current = pending > 0;
  }, [pending]);

  useEffect(() => {
    let last = connectionStatus(connectivity.getState());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = connectivity.subscribe(() => {
      const now = connectionStatus(connectivity.getState());
      clearTimeout(timer);
      if (now === 'online' && last !== 'online' && !holding.current) {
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

  const waiting = pending > 0 ? <OutboxSaved /> : null;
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
          {waiting !== null && <OutboxSee />}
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
          {waiting !== null && <OutboxSee />}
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
      {online && restored && !syncing && pending === 0 && (
        <div className="conn conn-ok">
          <Icon name="check" />
          <span>{es.connection.restored}</span>
        </div>
      )}
      <OutboxBar />
    </div>
  );
}

/** "En línea", quietly, in a screen's header. Shown from a tablet up, where there is room. */
export function OnlineDot() {
  const status = useConnectionStatus();
  if (status !== 'online') return null;
  return <span className="online-dot">{es.connection.online}</span>;
}
