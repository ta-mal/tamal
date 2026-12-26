import { useCallback, useEffect, useRef, useState } from 'react';
import { useSyncState } from '../local/store';
import { syncStatus } from '../local/sync';
import { S } from '../strings';
import { useDismiss } from './useDismiss';

/**
 * TM-1563 (design 7: "Pedido: the sync chip in the header"): the order screen, where the waiter
 * works, says when there is no internet, with Mesas's chip and its tap-to-explain (D29). While
 * all is well it shows nothing: the order keeps its room. "Listo: se subieron N pedidos" is
 * Mesas's alone: here a chip that comes and goes for 8 seconds would move the menu under the
 * waiter's finger. The region is always in the page (out of the flow while empty), so what
 * appears in it is announced.
 */
export function OrderSyncNote() {
  const offline = syncStatus(useSyncState()) === 'offline';
  const [explaining, setExplaining] = useState(false);
  useEffect(() => {
    if (!offline) setExplaining(false);
  }, [offline]);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(
    offline && explaining,
    useCallback(() => {
      setExplaining(false);
    }, []),
    root,
  );
  return (
    <div role="status" className="conn sync-note pos-order-sync" ref={root}>
      {offline ? (
        <button
          type="button"
          className="chip chip-warn chip-button"
          aria-expanded={explaining}
          onClick={() => {
            setExplaining((open) => !open);
          }}
        >
          {S.sync.offline}
        </button>
      ) : null}
      {offline && explaining && (
        <p className="sync-explain" data-testid="sync-explain">
          {S.sync.offlineExplain}
        </p>
      )}
    </div>
  );
}
