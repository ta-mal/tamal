import type { OutboxCounts } from '../local/outbox';

/** Past this long unsent, a sale is a thing for the manager to look at (#143: 24 hours). */
export const LATE_AFTER_MS = 24 * 60 * 60 * 1000;

/** D29 (design 9): past 10 minutes with changes waiting, Mesas says so in a quiet line. */
export const WAITING_LONG_MS = 10 * 60 * 1000;

export interface OutboxNotice {
  /** The oldest of them has waited more than 10 minutes. */
  waitingLong: boolean;
  /** Changes of this location on their way to the server: orders, shifts and cash movements. */
  count: number;
  /** The oldest of them was made more than 24 hours ago (on the clock `queued_at` is stamped with). */
  late: boolean;
}

/**
 * What the waiter's screen says about the outbox. Refused changes and those of another location
 * are not "waiting": nothing sends them from here. A device clock set back never makes a change
 * late (the age is never negative).
 */
export function outboxNotice(
  outbox: Pick<OutboxCounts, 'waiting' | 'cashWaiting' | 'oldestQueuedAt'>,
  now: number,
): OutboxNotice {
  const count = outbox.waiting + outbox.cashWaiting;
  const oldest = outbox.oldestQueuedAt;
  const late = count > 0 && oldest !== null && now - oldest > LATE_AFTER_MS;
  const waitingLong = count > 0 && oldest !== null && now - oldest > WAITING_LONG_MS;
  return { count, late, waitingLong };
}
