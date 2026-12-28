import { describe, expect, it } from 'vitest';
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
