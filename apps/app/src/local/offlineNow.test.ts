import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { offlineNow } from './offlineNow';
import type { SyncState } from './sync';

/** TM-1563: how the device is cut off, from the connectivity store and the sync engine. */
const fake = vi.hoisted(() => {
  const link: ConnectivityState = { network: 'online', api: 'reachable' };
  const fakeState: { link: ConnectivityState; problem: SyncState['problem'] } = {
    link,
    problem: null,
  };
  return fakeState;
});

vi.mock('../connectivity/store', () => ({ connectivity: { getState: () => fake.link } }));
vi.mock('./store', () => ({
  localSync: {
    getState: (): Partial<SyncState> => ({
      active: true,
      phase: 'idle',
      problem: fake.problem,
      lastSyncedAt: 1,
      outbox: { waiting: 0, cashWaiting: 0 } as SyncState['outbox'],
    }),
  },
}));

beforeEach(() => {
  fake.link = { network: 'online', api: 'reachable' };
  fake.problem = null;
});

describe('offlineNow', () => {
  it('the server answers: null', () => {
    expect(offlineNow()).toBeNull();
  });

  it('no network at all: network', () => {
    fake.link = { network: 'offline', api: 'reachable' };
    expect(offlineNow()).toBe('network');
  });

  it('a call could not reach the server, the device saying online: server', () => {
    fake.link = { network: 'online', api: 'unreachable' };
    expect(offlineNow()).toBe('server');
  });

  it('the sync could not get through: server', () => {
    fake.problem = 'unreachable';
    expect(offlineNow()).toBe('server');
  });
});
