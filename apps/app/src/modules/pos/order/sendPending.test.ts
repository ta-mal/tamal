import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  noteServerTime,
  resetServerClock,
  startStamping,
  stampNow,
} from '../../../local/serverClock';
import type { SyncState } from '../../../local/sync';
import { sendPending } from './sendPending';

const base = {
  active: true,
  phase: 'idle',
  problem: null,
  lastSyncedAt: 1,
  outbox: {
    misplaced: 0,
    waiting: 0,
    refused: 0,
    elsewhere: 0,
    cashWaiting: 0,
    cashRefused: 0,
    cashElsewhere: 0,
    oldestQueuedAt: null,
    problem: null,
    retryAt: null,
  },
} as unknown as SyncState;

const withState = (
  patch: Partial<SyncState>,
  outbox: Partial<SyncState['outbox']> = {},
): SyncState => ({ ...base, ...patch, outbox: { ...base.outbox, ...outbox } });

// TM-1895 (waiter loop r66): "Todo enviado" never shows while only this tablet holds the order.
describe('sendPending', () => {
  it('is null when all is up', () => {
    expect(sendPending(base, 0)).toBeNull();
  });

  it('says it is saved here while offline', () => {
    expect(sendPending(withState({ problem: 'unreachable' }), 0)).toBe(
      'Se enviará al volver el internet',
    );
  });

  it('counts what has waited over 10 minutes to go up while online', () => {
    const old = { waiting: 2, oldestQueuedAt: 0 };
    expect(sendPending(withState({}, old), 11 * 60_000)).toBe('2 sin subir');
    expect(sendPending(withState({}, { cashWaiting: 1, oldestQueuedAt: 0 }), 11 * 60_000)).toBe(
      '1 sin subir',
    );
  });

  it('does not flip for a send that is only on its way', () => {
    expect(sendPending(withState({}, { waiting: 1, oldestQueuedAt: 0 }), 5_000)).toBeNull();
  });
});

// TM-2153: `queued_at` is stamped with the server's clock of the PIN session (`stampNow`), so the
// ticket reads the wait on that clock by default, not on a tablet clock hours off.
describe('sendPending on a tablet whose clock is off (TM-2153)', () => {
  const NOW = Date.parse('2026-12-28T10:00:00Z');
  const tabletOff = (skewMs: number) => {
    vi.useFakeTimers({ now: NOW + skewMs });
    noteServerTime(new Date(NOW).toISOString(), NOW + skewMs);
    noteServerTime(new Date(NOW).toISOString(), NOW + skewMs);
    startStamping();
  };

  afterEach(() => {
    resetServerClock();
    vi.useRealTimers();
  });

  it('a tablet 3 h behind still says what waited over 10 minutes', () => {
    tabletOff(-3 * 3_600_000);
    const old = { waiting: 1, oldestQueuedAt: stampNow() - 11 * 60_000 };
    expect(sendPending(withState({}, old))).toBe('1 sin subir');
  });

  it('a tablet 3 h ahead does not flip for a change saved a moment ago', () => {
    tabletOff(3 * 3_600_000);
    const fresh = { waiting: 1, oldestQueuedAt: stampNow() - 5_000 };
    expect(sendPending(withState({}, fresh))).toBeNull();
  });
});
