import { describe, expect, it, vi } from 'vitest';
import { type Account, SessionOver } from './account';
import {
  CANCEL_KEY,
  type KeyValueStore,
  PLACE_KEY,
  SESSION_KEY,
  SessionKeeper,
} from './sessionKeeper';

/** The edge cases left over from #140 (issue #857). */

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

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let counter = 0;
function keeper(refresh = vi.fn(), store = memory(), clock = { t: T0 }) {
  const ended = vi.fn();
  const revoke = vi.fn(() => Promise.resolve());
  const k = new SessionKeeper({
    store,
    now: () => clock.t,
    refresh,
    onEnded: ended,
    revoke,
    newId: () => `sid-${++counter}`,
  });
  return { k, store, refresh, ended, clock, revoke };
}

const offlineError = () => new TypeError('Failed to fetch');

describe('a restore that finishes late', () => {
  it('does not save the session again after a sign-out in another tab', async () => {
    const first = keeper();
    first.k.begin(acct());
    const trade = deferred<Account>();
    const second = keeper(
      vi.fn(() => trade.promise),
      first.store,
      first.clock,
    );
    const restoring = second.k.restore();
    first.store.removeItem(SESSION_KEY); // signed out in another tab
    trade.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2' }));
    expect(await restoring).toEqual({ k: 'none' });
    expect(first.store.data.size).toBe(0);
    expect(await second.k.token()).toBeNull();
  });

  it('does not overwrite another person who signed in meanwhile', async () => {
    const first = keeper();
    first.k.begin(acct());
    const trade = deferred<Account>();
    const second = keeper(
      vi.fn(() => trade.promise),
      first.store,
      first.clock,
    );
    const restoring = second.k.restore();
    const other = keeper(vi.fn(), first.store, first.clock);
    other.k.begin(acct({ refreshToken: 'refresh-other' }));
    trade.resolve(acct({ refreshToken: 'refresh-2' }));
    expect(await restoring).toEqual({ k: 'none' });
    expect(first.store.getItem(SESSION_KEY)).toContain('refresh-other');
    expect(first.store.getItem(SESSION_KEY)).not.toContain('refresh-2');
  });
});

describe('leaving the offline screen with the password', () => {
  async function offlineStart() {
    const first = keeper();
    first.k.begin(acct());
    const refresh = vi.fn(() => Promise.reject(offlineError()));
    const second = keeper(refresh, first.store, first.clock);
    expect(await second.k.restore()).toEqual({ k: 'offline' });
    return { store: first.store, clock: first.clock, second };
  }

  it('removes the session here but keeps the refresh token to cancel it later', async () => {
    const { store, second } = await offlineStart();
    second.k.leaveOffline();
    expect(store.getItem(SESSION_KEY)).toBeNull();
    expect(store.getItem(CANCEL_KEY)).toContain('refresh-1');
  });

  it('cancels it at the server the next time there is internet, then forgets the token', async () => {
    const { store, clock, second } = await offlineStart();
    second.k.leaveOffline();
    const refresh = vi.fn(() =>
      Promise.resolve(acct({ token: 'access-9', refreshToken: 'refresh-9' })),
    );
    const next = keeper(refresh, store, clock);
    await next.k.settleCancel();
    expect(refresh).toHaveBeenCalledWith('refresh-1');
    expect(next.revoke).toHaveBeenCalledWith('access-9');
    expect(store.getItem(CANCEL_KEY)).toBeNull();
  });

  it('a new sign-in also settles it', async () => {
    const { store, clock, second } = await offlineStart();
    second.k.leaveOffline();
    const refresh = vi.fn(() => Promise.resolve(acct({ token: 'access-9' })));
    const next = keeper(refresh, store, clock);
    next.k.begin(acct({ refreshToken: 'refresh-new' }));
    await vi.waitFor(() => {
      expect(next.revoke).toHaveBeenCalledWith('access-9');
    });
    expect(store.getItem(SESSION_KEY)).toContain('refresh-new');
  });

  it('keeps waiting while there is still no internet, and drops a token the server already turned down', async () => {
    const { store, clock, second } = await offlineStart();
    second.k.leaveOffline();
    const still = keeper(
      vi.fn(() => Promise.reject(offlineError())),
      store,
      clock,
    );
    await still.k.settleCancel();
    expect(store.getItem(CANCEL_KEY)).toContain('refresh-1');
    expect(still.revoke).not.toHaveBeenCalled();
    const gone = keeper(
      vi.fn(() => Promise.reject(new SessionOver('gone'))),
      store,
      clock,
    );
    await gone.k.settleCancel();
    expect(store.getItem(CANCEL_KEY)).toBeNull();
    expect(gone.revoke).not.toHaveBeenCalled();
  });
});

describe('Salir with an access token that had run out', () => {
  it('keeps the token to cancel with until the cancel is done, so a closing tab loses nothing', async () => {
    const trade = deferred<Account>();
    const refresh = vi.fn(() => trade.promise);
    const { k, store, clock, revoke } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 3600_000 + 5000;
    k.touch();
    k.end('signed-out');
    // The tab closes here: the renewal is in flight and nothing else runs.
    expect(store.getItem(SESSION_KEY)).toBeNull();
    expect(store.getItem(CANCEL_KEY)).toContain('refresh-1');
    // The next opening finishes the cancel.
    const next = keeper(
      vi.fn(() => Promise.resolve(acct({ token: 'access-7' }))),
      store,
      clock,
    );
    await next.k.settleCancel();
    expect(next.revoke).toHaveBeenCalledWith('access-7');
    expect(store.getItem(CANCEL_KEY)).toBeNull();
    // This tab's own renewal then comes back: it stores nothing and cancels nothing it must not.
    trade.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2' }));
    await vi.waitFor(() => {
      expect(revoke).toHaveBeenCalled();
    });
    expect(store.getItem(SESSION_KEY)).toBeNull();
  });

  it('tracks the renewed refresh token and clears it once cancelled', async () => {
    const refresh = vi.fn(() =>
      Promise.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2' })),
    );
    const { k, store, clock, revoke } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 3600_000 + 5000;
    k.touch();
    k.end('signed-out');
    await vi.waitFor(() => {
      expect(revoke).toHaveBeenCalledWith('access-2');
    });
    await vi.waitFor(() => {
      expect(store.getItem(CANCEL_KEY)).toBeNull();
    });
  });
});

describe('a 401 on a call', () => {
  const later = () => ({ t: T0 + 600_000 });

  it('renews once and carries on, when the token was only out of date', async () => {
    const refresh = vi.fn(() =>
      Promise.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2', expiresAt: T0 + 9e9 })),
    );
    const { k, store, ended, clock } = keeper(refresh);
    k.begin(acct());
    Object.assign(clock, later());
    const out = await k.rejected();
    expect(out).toMatchObject({ token: 'access-2' });
    expect(ended).not.toHaveBeenCalled();
    expect(store.getItem(SESSION_KEY)).toContain('refresh-2');
  });

  it('does not end a session that is still valid when the renewal cannot reach the server', async () => {
    const { k, store, ended, clock } = keeper(vi.fn(() => Promise.reject(offlineError())));
    k.begin(acct());
    Object.assign(clock, later());
    expect(await k.rejected()).toBe('unreachable');
    expect(ended).not.toHaveBeenCalled();
    expect(store.getItem(SESSION_KEY)).toContain('refresh-1');
  });

  it('ends the session when the renewal is refused', async () => {
    const { k, store, ended, clock } = keeper(vi.fn(() => Promise.reject(new SessionOver('x'))));
    k.begin(acct());
    Object.assign(clock, later());
    expect(await k.rejected()).toBe('ended');
    expect(ended).toHaveBeenCalledWith('expired');
    expect(store.data.size).toBe(0);
  });

  it('ends it at once, with no renewal, when the token was only just made (no loop)', async () => {
    const refresh = vi.fn();
    const { k, ended } = keeper(refresh);
    k.begin(acct());
    expect(await k.rejected()).toBe('ended');
    expect(refresh).not.toHaveBeenCalled();
    expect(ended).toHaveBeenCalledWith('expired');
  });
});

describe('races between tabs', () => {
  it('a renewal finishing after another person signed in does not overwrite their sign-in', async () => {
    const trade = deferred<Account>();
    const { k, store, ended, clock } = keeper(vi.fn(() => trade.promise));
    k.begin(acct());
    clock.t = T0 + 3600_000;
    const call = k.token();
    const other = keeper(vi.fn(), store, clock);
    other.k.begin(acct({ refreshToken: 'refresh-other' }));
    trade.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2' }));
    expect(await call).toBeNull();
    expect(store.getItem(SESSION_KEY)).toContain('refresh-other');
    expect(ended).toHaveBeenCalledWith('expired');
  });

  it('a second end() after a takeover leaves the other person session alone', () => {
    const store = memory();
    const clock = { t: T0 };
    const a = keeper(vi.fn(), store, clock);
    const b = keeper(vi.fn(), store, clock);
    a.k.begin(acct());
    b.k.begin(acct({ refreshToken: 'refresh-b' }));
    a.k.storageChanged(SESSION_KEY, store.getItem(SESSION_KEY));
    expect(a.ended).toHaveBeenCalledTimes(1);
    a.k.end('signed-out');
    expect(store.getItem(SESSION_KEY)).toContain('refresh-b');
  });

  it('choosing a place does not write it over another person sign-in', () => {
    const store = memory();
    const clock = { t: T0 };
    const a = keeper(vi.fn(), store, clock);
    const b = keeper(vi.fn(), store, clock);
    a.k.begin(acct());
    b.k.begin(acct({ refreshToken: 'refresh-b' }));
    a.k.choosePlace('loc-a');
    expect(store.getItem(PLACE_KEY)).toBeNull();
    expect(store.getItem(SESSION_KEY)).toContain('refresh-b');
  });
});
