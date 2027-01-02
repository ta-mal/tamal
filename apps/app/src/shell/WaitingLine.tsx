import { useEffect, useState } from 'react';
import { stampNow } from '../local/serverClock';
import { useSyncState } from '../local/store';
import { S } from '../strings';
import { outboxNotice } from './outboxNotice';

/**
 * D29 (design 9, "Sin internet for 10 min+"): a quiet line on Mesas when orders have waited more
 * than 10 minutes for the internet. It says nothing while the tablet is online (a push that
 * fails online is "No se pudo sincronizar", not a missing network) and never asks for anything.
 */
export function WaitingLine() {
  const sync = useSyncState();
  // Not `syncStatus`: a retry in flight reads "syncing" for a moment and the line would blink.
  const offline = sync.active && sync.problem === 'unreachable';
  // TM-2153: on the clock `queued_at` is stamped with, not the tablet's own (hours off on some).
  const [now, setNow] = useState(() => stampNow());
  useEffect(() => {
    const t = window.setInterval(() => {
      setNow(stampNow());
    }, 30_000);
    return () => {
      window.clearInterval(t);
    };
  }, []);
  const notice = outboxNotice(sync.outbox, now);
  if (!offline || !notice.waitingLong) return null;
  return (
    <p className="pos-floor-waiting" role="status" data-testid="waiting-line">
      {S.pos.floor.waiting(notice.count)}
    </p>
  );
}
