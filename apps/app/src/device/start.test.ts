import { ApiError, type ApiClient } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { connectionStatus, createConnectivity, observeApi } from '../connectivity/connectivity';
import { MemoryKeyValue } from './store';
import { type Paired, Tablet } from './tablet';
import { checkPaired } from './sync';

const PAIRED: Paired = {
  deviceId: 'dev-1',
  name: 'Caja 1',
  folioPrefix: 'A',
  tenant: { id: 't1', name: 'Taquería' },
  location: { id: 'l1', name: 'Centro' },
};

function fail(code: ApiError['code'], status: number, operation: ApiError['operation']) {
  return new ApiError({ operation, code, status, message: code, messageEs: code });
}

/** An api whose one call is the pull; it answers with `result` (an error is thrown). */
function pullApi(result: unknown) {
  const seen: { operation: string; query: unknown }[] = [];
  const api = {
    seen,
    call(operation: string, input?: { query?: unknown }) {
      seen.push({ operation, query: input?.query });
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
  };
  return api;
}

describe('the start-up check of a paired tablet (#822): needs no local database', () => {
  it('no answer from the server: the connectivity store says unreachable at once', async () => {
    // The local database is still opening (the sync has not started): only this check runs.
    const connectivity = createConnectivity({ probe: () => Promise.resolve() });
    const raw = pullApi(fail('network_error', 0, 'pullPosChanges'));
    const api = observeApi(raw as unknown as ApiClient, (r) => {
      connectivity.reportApi(r);
    });
    const tablet = new Tablet(new MemoryKeyValue());
    expect(connectionStatus(connectivity.getState())).toBe('online');
    expect(await checkPaired(api, tablet, PAIRED)).toBe('later');
    expect(connectionStatus(connectivity.getState())).toBe('serverUnreachable');
  });

  it('a manager un-paired the tablet: it says so and forgets the pairing', async () => {
    const tablet = new Tablet(new MemoryKeyValue());
    const api = pullApi(fail('device_revoked', 401, 'pullPosChanges'));
    expect(await checkPaired(api as unknown as ApiClient, tablet, PAIRED)).toBe('revoked');
    expect(await tablet.unpairedReason()).toBe('revoked');
  });

  it('a server that does not know the token: un-paired too', async () => {
    const tablet = new Tablet(new MemoryKeyValue());
    const api = pullApi(fail('unauthenticated', 401, 'pullPosChanges'));
    expect(await checkPaired(api as unknown as ApiClient, tablet, PAIRED)).toBe('unknown');
  });

  it('a proxy 401 or a 503 keeps the pairing; a good answer is ok', async () => {
    const tablet = new Tablet(new MemoryKeyValue());
    const proxy = pullApi(fail('bad_response', 401, 'pullPosChanges'));
    expect(await checkPaired(proxy as unknown as ApiClient, tablet, PAIRED)).toBe('later');
    const down = pullApi(fail('unavailable', 503, 'pullPosChanges'));
    expect(await checkPaired(down as unknown as ApiClient, tablet, PAIRED)).toBe('later');
    const good = pullApi({ changes: {}, cursor: '0', has_more: false });
    expect(await checkPaired(good as unknown as ApiClient, tablet, PAIRED)).toBe('ok');
    // One page of one change: the answer is never used, only whether the token is accepted.
    expect(good.seen).toEqual([
      { operation: 'pullPosChanges', query: { location_id: 'l1', cursor: '0', limit: 1 } },
    ]);
  });
});
