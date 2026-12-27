import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@tamal/api-client';
import type { ApiClient, PosSnapshot } from '@tamal/api-client';
import { MemoryKeyValue } from './store';
import { type Paired, Tablet } from './tablet';
import { startStaffRefresh, unpairedBy } from './sync';

const PAIRED: Paired = {
  deviceId: 'dev-1',
  name: 'Caja 1',
  folioPrefix: 'A',
  tenant: { id: 't1', name: 'Taquería' },
  location: { id: 'l1', name: 'Centro' },
};

/** An api whose only call is the snapshot; `calls` counts the downloads. */
function snapshotApi() {
  const api = {
    calls: 0,
    call(operation: string) {
      expect(operation).toBe('getPosSnapshot');
      api.calls += 1;
      return Promise.resolve({
        staff: [],
        generated_at: new Date().toISOString(),
      } as unknown as PosSnapshot);
    },
  };
  return api;
}

const flush = () => new Promise((r) => setTimeout(r, 20));

describe('the staff refresh at the start of the app (#774)', () => {
  it('a tablet that took the staff list a moment ago does not download the snapshot again', async () => {
    const tablet = new Tablet(new MemoryKeyValue());
    await tablet.saveStaff([], new Date().toISOString());
    const api = snapshotApi();
    const stop = startStaffRefresh({
      api: api as unknown as ApiClient,
      tablet,
      paired: PAIRED,
      everyMs: 60_000,
      onResult: () => undefined,
    });
    await flush();
    stop();
    expect(api.calls).toBe(0);
  });

  it('waits out the rest of the 5 minutes, then refreshes; a list older than that refreshes at once', async () => {
    vi.useFakeTimers();
    try {
      const tablet = new Tablet(new MemoryKeyValue());
      await tablet.saveStaff([], new Date(Date.now() - 120_000).toISOString());
      const api = snapshotApi();
      const stop = startStaffRefresh({
        api: api as unknown as ApiClient,
        tablet,
        paired: PAIRED,
        everyMs: 300_000,
        onResult: () => undefined,
      });
      await vi.advanceTimersByTimeAsync(170_000);
      expect(api.calls).toBe(0);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(api.calls).toBe(1);
      stop();

      await tablet.saveStaff([], new Date(Date.now() - 400_000).toISOString());
      const stop2 = startStaffRefresh({
        api: api as unknown as ApiClient,
        tablet,
        paired: PAIRED,
        everyMs: 300_000,
        onResult: () => undefined,
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(api.calls).toBe(2);
      stop2();
    } finally {
      vi.useRealTimers();
    }
  });

  it('React starting the effect twice (start, stop, start) downloads once, not twice', async () => {
    const kv = new MemoryKeyValue();
    await kv.set('paired', PAIRED); // #1764: a list is saved only while the tablet is paired
    const tablet = new Tablet(kv);
    const api = snapshotApi();
    const options = {
      api: api as unknown as ApiClient,
      tablet,
      paired: PAIRED,
      everyMs: 60_000,
      onResult: () => undefined,
    };
    startStaffRefresh(options)();
    const stop = startStaffRefresh(options);
    await flush();
    stop();
    expect(api.calls).toBe(1);
    expect((await tablet.loadStaff())?.staff).toEqual([]);
  });
});

function err(code: ApiError['code'], status: number, operation: ApiError['operation']) {
  return new ApiError({ operation, code, status, message: code, messageEs: code });
}

describe('when a device-token answer means "not paired"', () => {
  it('a manager un-paired it: device_revoked, on any call', () => {
    expect(unpairedBy(err('device_revoked', 401, 'getPosSnapshot'))).toBe('revoked');
    expect(unpairedBy(err('device_revoked', 401, 'startPinSession'))).toBe('revoked');
  });

  it('the server does not know its token: unauthenticated on the snapshot', () => {
    expect(unpairedBy(err('unauthenticated', 401, 'getPosSnapshot'))).toBe('unknown');
  });

  it('or on the pull, which also carries only the device token (#142)', () => {
    expect(unpairedBy(err('unauthenticated', 401, 'pullPosChanges'))).toBe('unknown');
    // A PIN session's call also carries a person's token: its 401 is not about the pairing.
    expect(unpairedBy(err('unauthenticated', 401, 'startPinSession'))).toBeNull();
  });

  it('a 401 that is not the contract’s (a proxy page, say) keeps the pairing', () => {
    expect(unpairedBy(err('bad_response', 401, 'getPosSnapshot'))).toBeNull();
  });

  it('anything else keeps the pairing', () => {
    expect(unpairedBy(err('unavailable', 503, 'getPosSnapshot'))).toBeNull();
    expect(unpairedBy(new Error('offline'))).toBeNull();
  });
});
