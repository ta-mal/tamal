import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useMarkMenu, useSoldOutPlace } from '../../../local/kitchenMarks';
import { onServerClock, serverClockKnown, serverClockMoves } from '../../../local/serverClock';
import {
  agotadosAsk,
  businessDayOf,
  dismissed,
  nextDay,
  nextNotice,
  type Notice,
  noticeToShow,
  type NoticeState,
  readNoticeState,
  saveNoticeState,
} from '../../../local/soldOutNotice';
import { useSyncState } from '../../../local/store';
import { usePosContext } from '../PosContext';
import { NOTICE, noticeText } from '../kitchen/soldOutStrings';
import './soldOutNotice.css';

/**
 * #1740 (proposed, "agotados-de-ayer"): on Mesas, a manager (whoever holds `pos.sold_out`) is told
 * once per business day which "por hoy" dishes came back and which still are agotado. The day is
 * the corte's, on the server's clock; nothing is said until the tablet knows it. It never blocks:
 * no modal, and the tables stay tappable around it.
 */
export function SoldOutNotice({ toKitchen }: { toKitchen: (() => void) | undefined }) {
  const pos = usePosContext();
  const allowed = pos?.permissions.includes('pos.sold_out') === true;
  const { hasSnapshot } = useSyncState();
  const menu = useMarkMenu();
  const place = useSoldOutPlace();
  const clock = useSyncExternalStore(serverClockMoves.subscribe, serverClockMoves.getVersion);
  const [shown, setShown] = useState<{ notice: Notice; state: NoticeState } | null>(null);
  const visible = useRef(false);
  visible.current = shown !== null;

  useEffect(() => {
    // Whoever is on Mesas keeps the tablet's memory of what is agotado (a cashier all evening,
    // the manager not there); only a person with `pos.sold_out` is told.
    if (hasSnapshot !== true || menu === null || place?.locationId === undefined) return;
    if (!serverClockKnown()) return;
    const nowMs = onServerClock(Date.now());
    const today = businessDayOf(nowMs, place);
    const state = nextNotice(readNoticeState(), menu, today, place, nowMs);
    saveNoticeState(state);
    const notice = noticeToShow(state, today);
    setShown(allowed && notice !== null ? { notice, state } : null);
  }, [allowed, hasSnapshot, menu, place, clock]);

  const close = useCallback(
    (open: boolean) => {
      if (shown === null) return;
      saveNoticeState(dismissed(shown.state));
      setShown(null);
      if (open) {
        agotadosAsk.ask();
        toKitchen?.();
      }
    },
    [shown, toKitchen],
  );
  // Leaving Mesas says it was seen: it is said once.
  useEffect(
    () => () => {
      const state = readNoticeState();
      if (state !== null && visible.current) saveNoticeState(dismissed(state));
    },
    [],
  );

  if (shown === null) return null;
  const { notice } = shown;
  const canOpen = notice.still.length > 0 && toKitchen !== undefined;
  return (
    <div className="pos-soldout-notice" role="status" data-testid="sold-out-notice">
      <p>{noticeText(notice.back, notice.still, nextDay(notice.from) === notice.day)}</p>
      <button
        type="button"
        className="pos-chip"
        data-testid="sold-out-notice-action"
        onClick={() => {
          close(canOpen);
        }}
      >
        {canOpen ? NOTICE.see : NOTICE.ok}
      </button>
    </div>
  );
}
