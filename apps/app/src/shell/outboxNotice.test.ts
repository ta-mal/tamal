import { describe, expect, it } from 'vitest';
import { LATE_AFTER_MS, outboxNotice, WAITING_LONG_MS } from './outboxNotice';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const none = { waiting: 0, cashWaiting: 0, oldestQueuedAt: null };

describe('outboxNotice (#143)', () => {
  it('says nothing when nothing waits', () => {
    expect(outboxNotice(none, NOW)).toEqual({ count: 0, late: false, waitingLong: false });
  });

  it('counts orders and cash together', () => {
    const n = outboxNotice({ waiting: 3, cashWaiting: 2, oldestQueuedAt: NOW - 1000 }, NOW);
    expect(n).toEqual({ count: 5, late: false, waitingLong: false });
  });

  it('is late only past 24 hours', () => {
    const base = { waiting: 1, cashWaiting: 0 };
    expect(outboxNotice({ ...base, oldestQueuedAt: NOW - LATE_AFTER_MS }, NOW).late).toBe(false);
    expect(outboxNotice({ ...base, oldestQueuedAt: NOW - LATE_AFTER_MS - 1 }, NOW).late).toBe(true);
  });

  it('a clock set back does not make a change late', () => {
    expect(
      outboxNotice({ waiting: 1, cashWaiting: 0, oldestQueuedAt: NOW + 5 * LATE_AFTER_MS }, NOW)
        .late,
    ).toBe(false);
  });

  it('is waiting-long only past 10 minutes (D29, design 9)', () => {
    const base = { waiting: 2, cashWaiting: 0 };
    expect(outboxNotice({ ...base, oldestQueuedAt: NOW - WAITING_LONG_MS }, NOW).waitingLong).toBe(
      false,
    );
    expect(
      outboxNotice({ ...base, oldestQueuedAt: NOW - WAITING_LONG_MS - 1 }, NOW).waitingLong,
    ).toBe(true);
    expect(
      outboxNotice({ waiting: 0, cashWaiting: 0, oldestQueuedAt: null }, NOW).waitingLong,
    ).toBe(false);
  });

  it('a refused change that is old does not count as waiting', () => {
    // The engine's `oldestQueuedAt` covers only what is still on its way; nothing waiting, nothing late.
    expect(
      outboxNotice({ waiting: 0, cashWaiting: 0, oldestQueuedAt: NOW - 3 * LATE_AFTER_MS }, NOW),
    ).toEqual({
      count: 0,
      late: false,
      waitingLong: false,
    });
  });
});
