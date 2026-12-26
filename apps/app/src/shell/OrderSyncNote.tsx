import { useEffect, useState } from 'react';
import { useSyncState } from '../local/store';
import { syncStatus } from '../local/sync';
import { S } from '../strings';
import { useUploadedNotice } from './uploadNotice';

/**
 * TM-1563 (design 7: "Pedido: the sync chip in the header"): the order screen, where the waiter
 * works, says when there is no internet, with Mesas's chip and its tap-to-explain (D29), and
 * once that the orders kept here went up. While all is well it shows nothing: the order keeps
 * its room. The region is always in the page (out of the flow while empty), so what appears in
 * it is announced.
 */
export function OrderSyncNote() {
  const offline = syncStatus(useSyncState()) === 'offline';
  const uploaded = useUploadedNotice();
  const [explaining, setExplaining] = useState(false);
  useEffect(() => {
    if (!offline) setExplaining(false);
  }, [offline]);
  return (
    <div role="status" className="conn sync-note pos-order-sync">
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
      ) : (
        uploaded !== null && (
          <span className="chip chip-ok" data-testid="uploaded-notice">
            {S.sync.uploaded(uploaded)}
          </span>
        )
      )}
      {offline && explaining && (
        <p className="sync-explain" data-testid="sync-explain">
          {S.sync.offlineExplain}
        </p>
      )}
    </div>
  );
}
