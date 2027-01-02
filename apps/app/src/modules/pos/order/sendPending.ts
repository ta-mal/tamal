import { stampNow } from '../../../local/serverClock';
import { type SyncState, syncStatus } from '../../../local/sync';
import { outboxNotice } from '../../../shell/outboxNotice';
import { S } from '../../../strings';

/**
 * TM-1895 (waiter loop r66 nit): "Todo enviado" says the kitchen and the server have it. While
 * the tablet has no internet, or changes have waited to go up past D29's 10 minutes, only this
 * tablet holds the order, so the ticket says that in the existing sync words instead ("Se enviará
 * al volver el internet", "N sin subir"). A change that went a moment ago and is still on its way (every
 * send is, for a second or two) does not flip the words back and forth. Null: "Todo enviado".
 * TM-2153: `now` is on the clock `queued_at` is stamped with (`stampNow`), not the tablet's own.
 */
export function sendPending(state: SyncState, now: number = stampNow()): string | null {
  // TODO: #1898 a refused change (`notUploaded`) still reads "Todo enviado"; the 10-minute flip needs a ticking `now`.
  if (syncStatus(state) === 'offline') return S.pos.ticket.offlineFoot;
  const notice = outboxNotice(state.outbox, now);
  return notice.waitingLong ? S.sync.unsent(notice.count) : null;
}
