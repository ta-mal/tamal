import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncState } from '../local/sync';

/**
 * TM-1563: the app's one "orders went up" watch, driven by a fake sync engine. Un-pairing
 * (`forgetLocal`) ends it at once, even when a new pairing starts before `forget` is done and
 * the engine never reads "off" in between.
 */
const fake = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const leaving = new Set<() => void>();
  const outbox = {
    waiting: 0,
    refused: 0,
    elsewhere: 0,
    cashWaiting: 0,
    cashRefused: 0,
    cashElsewhere: 0,
    oldestQueuedAt: null,
    problem: null,
    retryAt: null,
    misplaced: 0,
  };
  const state: { value: SyncState } = {
    value: {
      active: true,
      phase: 'idle',
      hasSnapshot: true,
      problem: null,
      lastSyncedAt: 1,
      changes: 0,
      leftover: false,
      outbox,
    },
  };
  return {
    listeners,
    leaving,
    state,
    emit(patch: Partial<SyncState>, box: Partial<SyncState['outbox']> = {}) {
      state.value = { ...state.value, ...patch, outbox: { ...state.value.outbox, ...box } };
      for (const listener of listeners) listener();
    },
    forget() {
      for (const listener of leaving) listener();
    },
  };
});

vi.mock('../local/store', () => ({
  localSync: {
    getState: () => fake.state.value,
    subscribe: (listener: () => void) => {
      fake.listeners.add(listener);
      return () => fake.listeners.delete(listener);
    },
  },
  onForget: (listener: () => void) => {
    fake.leaving.add(listener);
    return () => fake.leaving.delete(listener);
  },
}));

const { uploadedNow } = await import('./uploadNotice');

beforeEach(() => {
  fake.emit({ problem: null, active: true }, { waiting: 0, refused: 0, elsewhere: 0 });
});

describe('the app-wide notice (TM-1563)', () => {
  it('orders kept offline go up: the notice shows', () => {
    fake.emit({ problem: 'unreachable' }, { waiting: 2 });
    fake.emit({ problem: null }, { waiting: 0 });
    expect(uploadedNow()).toBe(2);
  });

  it('un-paired and paired again before forget ends: nothing says the kept orders went up', () => {
    fake.emit({ problem: 'unreachable' }, { waiting: 2 });
    // forgetLocal: the orders stay on the device as another location's; the engine stays active.
    fake.forget();
    fake.emit({ problem: null }, { waiting: 0, elsewhere: 2 });
    expect(uploadedNow()).toBeNull();
  });

  it('the engine still shows the old location for a moment after forget: no notice comes of it', () => {
    fake.emit({ problem: 'unreachable' }, { waiting: 2 });
    fake.forget();
    // The new pairing's first cycle starts while `forget` still counts: old problem, old count.
    fake.emit({ hasSnapshot: false, problem: 'unreachable' }, { waiting: 2 });
    fake.emit({}, { waiting: 0, elsewhere: 2 });
    fake.emit({ problem: null, hasSnapshot: true }, { waiting: 0, elsewhere: 2 });
    expect(uploadedNow()).toBeNull();
    // The new location in step: its own orders kept offline later say so as usual.
    fake.emit({ problem: 'unreachable' }, { waiting: 1 });
    fake.emit({ problem: null }, { waiting: 0 });
    expect(uploadedNow()).toBe(1);
  });

  it('a notice on screen goes when the tablet is un-paired', () => {
    fake.emit({ problem: 'unreachable' }, { waiting: 1 });
    fake.emit({ problem: null }, { waiting: 0 });
    expect(uploadedNow()).toBe(1);
    fake.forget();
    expect(uploadedNow()).toBeNull();
  });
});
