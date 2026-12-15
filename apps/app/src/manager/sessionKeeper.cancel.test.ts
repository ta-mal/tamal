import { describe, expect, it, vi } from 'vitest';
import { type Account, SessionOver } from './account';
import {
  CANCEL_KEY,
  IDLE_LIMIT_MS,
  type KeyValueStore,
  SESSION_KEY,
  SessionKeeper,
} from './sessionKeeper';

/** Round 2 of #857: a pending cancel is finished on every opening, and a 401 is judged by its token. */

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const T0 = 1_800_000_000_000;
const acct = (over: Partial<Account> = {}): Account => ({
  token: 'access-1',
  refreshToken: 'refresh-1',
  expiresAt: T0 + 3600_000,
  ...over,
});

let counter = 0;
function keeper(
  refresh = vi.fn(),
  store = memory(),
  clock = { t: T0 },
  revoke = vi.fn(() => Promise.resolve()),
) {
  const ended = vi.fn();
  const k = new SessionKeeper({
    store,
    now: () => clock.t,
    refresh,
    onEnded: ended,
    revoke,
    newId: () => `cancel-sid-${++counter}`,
  });
  return { k, store, refresh, ended, clock, revoke };
}

const offlineError = () => new TypeError('Failed to fetch');
const tokensIn = (store: KeyValueStore) =>
  (JSON.parse(store.getItem(CANCEL_KEY) ?? '[]') as { refreshToken: string }[]).map(
    (c) => c.refreshToken,
  );

describe('a cancel that is still to do', () => {
  it('is finished when the app opens, even with no session saved', async () => {
    const first = keeper();
    first.k.begin(acct());
    const offline = keeper(
      vi.fn(() => Promise.reject(offlineError())),
      first.store,
      first.clock,
    );
    await offline.k.restore();
    offline.k.leaveOffline();
    expect(tokensIn(first.store)).toEqual(['refresh-1']);
    const refresh = vi.fn(() => Promise.resolve(acct({ token: 'access-9', refreshToken: 'r9' })));
    const opening = keeper(refresh, first.store, first.clock);
    expect(await opening.k.restore()).toEqual({ k: 'none' });
    await vi.waitFor(() => {
      expect(opening.revoke).toHaveBeenCalledWith('access-9');
    });
    expect(first.store.getItem(CANCEL_KEY)).toBeNull();
  });

  it('is kept when Salir cannot reach the server, even with a valid access token', async () => {
    const revoke = vi.fn(() => Promise.reject(offlineError()));
    const { k, store } = keeper(vi.fn(), memory(), { t: T0 }, revoke);
    k.begin(acct());
    k.end('signed-out');
    await vi.waitFor(() => {
      expect(tokensIn(store)).toEqual(['refresh-1']);
    });
    // Later, with internet, it is finished.
    const refresh = vi.fn(() => Promise.resolve(acct({ token: 'access-5', refreshToken: 'r5' })));
    const next = keeper(refresh, store);
    await next.k.settleCancel();
    expect(next.revoke).toHaveBeenCalledWith('access-5');
    expect(store.getItem(CANCEL_KEY)).toBeNull();
  });

  it('keeps every session left offline, not only the last', async () => {
    const store = memory();
    for (const t of ['refresh-a', 'refresh-b']) {
      const first = keeper(vi.fn(), store);
      first.k.begin(acct({ refreshToken: t }));
      const offline = keeper(
        vi.fn(() => Promise.reject(offlineError())),
        store,
        first.clock,
      );
      await offline.k.restore();
      offline.k.leaveOffline();
    }
    expect(tokensIn(store)).toEqual(['refresh-a', 'refresh-b']);
  });

  it('tries one older than the idle limit once, then removes it from storage even with no internet', async () => {
    const first = keeper();
    first.k.begin(acct());
    const offline = keeper(
      vi.fn(() => Promise.reject(offlineError())),
      first.store,
      first.clock,
    );
    await offline.k.restore();
    offline.k.leaveOffline();
    first.clock.t += IDLE_LIMIT_MS + 1;
    const next = keeper(
      vi.fn(() => Promise.reject(offlineError())),
      first.store,
      first.clock,
    );
    await next.k.settleCancel();
    expect(next.refresh).toHaveBeenCalledTimes(1);
    expect(first.store.getItem(CANCEL_KEY)).toBeNull();
  });

  it('removes a garbled value instead of keeping it', async () => {
    const store = memory();
    store.setItem(CANCEL_KEY, 'not json');
    await keeper(vi.fn(), store).k.settleCancel();
    expect(store.getItem(CANCEL_KEY)).toBeNull();
  });

  it('is not made by an offline screen about a session another person has replaced', async () => {
    const first = keeper();
    first.k.begin(acct());
    const offline = keeper(
      vi.fn(() => Promise.reject(offlineError())),
      first.store,
      first.clock,
    );
    await offline.k.restore();
    const other = keeper(vi.fn(), first.store, first.clock);
    other.k.begin(acct({ refreshToken: 'refresh-other' }));
    offline.k.leaveOffline();
    expect(first.store.getItem(SESSION_KEY)).toContain('refresh-other');
    expect(first.store.getItem(CANCEL_KEY)).toBeNull();
  });

  it('a restore that comes too late cancels the session it just made', async () => {
    const first = keeper();
    first.k.begin(acct());
    let resolve: (a: Account) => void = () => undefined;
    const trade = new Promise<Account>((r) => {
      resolve = r;
    });
    const late = keeper(
      vi.fn(() => trade),
      first.store,
      first.clock,
    );
    const restoring = late.k.restore();
    first.store.removeItem(SESSION_KEY);
    resolve(acct({ token: 'access-late', refreshToken: 'refresh-late' }));
    expect(await restoring).toEqual({ k: 'none' });
    await vi.waitFor(() => {
      expect(late.revoke).toHaveBeenCalledWith('access-late');
    });
  });

  it('a refused cancel is dropped, not retried for ever', async () => {
    const first = keeper();
    first.k.begin(acct());
    const offline = keeper(
      vi.fn(() => Promise.reject(offlineError())),
      first.store,
      first.clock,
    );
    await offline.k.restore();
    offline.k.leaveOffline();
    const gone = keeper(
      vi.fn(() => Promise.reject(new SessionOver('gone'))),
      first.store,
    );
    await gone.k.settleCancel();
    expect(first.store.getItem(CANCEL_KEY)).toBeNull();
  });
});

describe('a 401 judged by the token it was for', () => {
  it('a call that went out with the old token after a failed renewal does not end the session another call renewed', async () => {
    const refresh = vi
      .fn()
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValueOnce(
        acct({ token: 'access-2', refreshToken: 'refresh-2', expiresAt: T0 + 9e9 }),
      );
    const { k, ended, clock } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 3600_000; // the token is about to run out
    expect(await k.token()).toBe('access-1'); // the renewal failed: call X goes out with it
    expect(await k.token()).toBe('access-2'); // call Y renews
    expect(await k.rejected('access-1')).toMatchObject({ token: 'access-2' }); // X's 401
    expect(ended).not.toHaveBeenCalled();
  });

  it('a call that went out with an older token does not renew again or end the session', async () => {
    const refresh = vi.fn(() =>
      Promise.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2', expiresAt: T0 + 9e9 })),
    );
    const { k, ended, clock } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 60_000;
    const first = await k.rejected('access-1');
    expect(first).toMatchObject({ token: 'access-2' });
    // Another call, made together with the first, comes back late with the same old token.
    const second = await k.rejected('access-1');
    expect(second).toMatchObject({ token: 'access-2' });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(ended).not.toHaveBeenCalled();
  });

  it('a 401 for the renewed token soon after ends the session instead of renewing for ever', async () => {
    const refresh = vi.fn(() =>
      Promise.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2', expiresAt: T0 + 9e9 })),
    );
    const { k, ended, clock } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 60_000;
    await k.rejected('access-1');
    clock.t += 60_000; // more than 10 seconds, less than 5 minutes
    expect(await k.rejected('access-2')).toBe('ended');
    expect(ended).toHaveBeenCalledWith('expired');
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
