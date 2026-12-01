import { useEffect, useState } from 'react';
import { useServices } from '../app/services';
import { connectionStatus } from '../connectivity/connectivity';
import { useConnectionStatus } from '../connectivity/useConnectivity';
import { es } from '../strings';
import { Icon } from '../ui/Icon';

/** How long "Conexión restablecida" stays before the bar goes away. */
const RESTORED_MS = 3000;

/**
 * The connection bar: calm, always in the same place (above the screen's title), and only
 * there when there is something to say. No network, or a server that does not answer, and
 * for a moment the good news that it is back.
 *
 * #142 adds what the POS needs on top: how many changes wait to be sent, and "sincronizando".
 */
export function ConnectionBanner() {
  const { connectivity } = useServices();
  const status = useConnectionStatus();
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

  // The region is always in the page, so a screen reader announces what appears inside it.
  return (
    <div role="status" className="conn-region">
      {status === 'offline' && (
        <div className="conn conn-warn">
          <Icon name="cloudOff" />
          <span>
            <b>{es.connection.offline}</b> {es.connection.offlineDetail}
          </span>
        </div>
      )}
      {status === 'serverUnreachable' && (
        <div className="conn conn-warn">
          <Icon name="cloudOff" />
          <span>
            <b>{es.connection.serverUnreachable}</b> {es.connection.serverUnreachableDetail}
          </span>
          <button type="button" className="conn-action" onClick={connectivity.checkNow}>
            {es.connection.retry}
          </button>
        </div>
      )}
      {status === 'online' && restored && (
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
