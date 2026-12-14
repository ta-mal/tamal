import { describe, expect, it, vi } from 'vitest';
import { type Account, SessionOver } from './account';
import {
  IDLE_LIMIT_MS,
  type KeyValueStore,
  PLACE_KEY,
  REFRESH_AHEAD_MS,
  SESSION_KEY,
  SessionKeeper,
} from './sessionKeeper';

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

function keeper(refresh = vi.fn(), store = memory(), clock = { t: T0 }) {
  const ended = vi.fn();
  const revoke = vi.fn(() => Promise.resolve());
  const k = new SessionKeeper({ store, now: () => clock.t, refresh, onEnded: ended, revoke });
  return { k, store, refresh, ended, clock, revoke };
}

describe('an open app, other tabs and the idle limit', () => {
  it('ends a session left open and unused past the limit, even on the next tap', async () => {
    const { k, clock, ended, store } = keeper();
    k.begin(acct({ expiresAt: T0 + 100 * 3600_000 }));
    clock.t += IDLE_LIMIT_MS + 1;
    k.touch();
    expect(ended).toHaveBeenCalledWith('expired');
    expect(await k.token()).toBeNull();
    expect(store.data.size).toBe(0);
  });

  it('a token renewal is not use: it does not move the idle clock', async () => {
    const refresh = vi.fn(() => Promise.resolve(acct({ refreshToken: 'refresh-2' })));
    const { k, clock, ended } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 3600_000; // renewed by a background call
    await k.token();
    clock.t = T0 + IDLE_LIMIT_MS + 1;
    expect(await k.token()).toBeNull();
    expect(ended).toHaveBeenCalledWith('expired');
  });

  it('a tap keeps the session going', async () => {
    const { k, clock, ended } = keeper();
    k.begin(acct({ expiresAt: T0 + 100 * 3600_000 }));
    for (let h = 1; h <= 30; h++) {
      clock.t = T0 + h * 3600_000;
      k.touch();
    }
    expect(ended).not.toHaveBeenCalled();
    expect(await k.token()).toBe('access-1');
  });

  it('a sign-out in another tab ends this one and is not written back', () => {
    const { k, store, ended, clock } = keeper();
    k.begin(acct());
    store.removeItem(SESSION_KEY); // the other tab signed out
    clock.t += 120_000;
    k.touch();
    expect(ended).toHaveBeenCalledWith('expired');
    expect(store.data.size).toBe(0);
  });

  it('renews with the refresh token another tab wrote, never the one it already used up', async () => {
    const refresh = vi.fn(() => Promise.resolve(acct({ token: 'access-3', refreshToken: 'r3' })));
    const { k, store, clock } = keeper(refresh);
    k.begin(acct());
    // The same sign-in, renewed in another tab.
    const saved = JSON.parse(store.getItem(SESSION_KEY) ?? '{}') as object;
    store.setItem(SESSION_KEY, JSON.stringify({ ...saved, refreshToken: 'r2-from-other-tab' }));
    clock.t = T0 + 3600_000;
    expect(await k.token()).toBe('access-3');
    expect(refresh).toHaveBeenCalledWith('r2-from-other-tab');
  });

  it('signing out also cancels the session at the server, once, with the access token', () => {
    const { k, revoke } = keeper();
    k.begin(acct());
    k.end('signed-out');
    expect(revoke).toHaveBeenCalledWith('access-1');
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('cancels with a fresh access token when the one held ran out while nobody called', async () => {
    const refresh = vi.fn(() =>
      Promise.resolve(acct({ token: 'access-fresh', refreshToken: 'refresh-2' })),
    );
    const { k, clock, revoke } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 3600_000 + 5000;
    k.touch(); // still inside the idle limit
    k.end('signed-out');
    await vi.waitFor(() => {
      expect(revoke).toHaveBeenCalledWith('access-fresh');
    });
    expect(refresh).toHaveBeenCalledWith('refresh-1');
  });

  it('another person signing in in another tab ends this tab without touching their session', async () => {
    const store = memory();
    const clock = { t: T0 };
    const a = keeper(vi.fn(), store, clock);
    const b = keeper(vi.fn(), store, clock);
    a.k.begin(acct());
    b.k.begin(acct({ token: 'access-y', refreshToken: 'refresh-y' }));
    const theirs = store.getItem(SESSION_KEY);
    expect(await a.k.token()).toBeNull(); // never goes out as the other person
    expect(a.ended).toHaveBeenCalledWith('expired');
    expect(store.getItem(SESSION_KEY)).toBe(theirs);
    expect(b.ended).not.toHaveBeenCalled();
    expect(await b.k.token()).toBe('access-y');
  });

  it('the storage event of a sign-out or of another sign-in ends this tab; a renewal does not', () => {
    const { k, store, ended } = keeper();
    k.begin(acct());
    const mine = store.getItem(SESSION_KEY);
    k.storageChanged(SESSION_KEY, mine);
    k.storageChanged('unrelated', null);
    expect(ended).not.toHaveBeenCalled();
    store.removeItem(SESSION_KEY);
    k.storageChanged(SESSION_KEY, null);
    expect(ended).toHaveBeenCalledWith('expired');
  });

  it('a tab left idle for hours does not end the session another tab is using', async () => {
    const store = memory();
    const clock = { t: T0 };
    const a = keeper(vi.fn(), store, clock);
    a.k.begin(acct({ expiresAt: T0 + 100 * 3600_000 }));
    // Tab B opened from the same saved sign-in.
    const b = keeper(
      vi.fn(() => Promise.resolve(acct({ expiresAt: T0 + 100 * 3600_000 }))),
      store,
      clock,
    );
    await b.k.restore();
    for (let h = 1; h <= 20; h++) {
      clock.t = T0 + h * 3600_000;
      a.k.touch(); // the manager works in tab A all day
    }
    b.k.touch(); // then clicks on tab B, idle 20 hours by its own clock
    expect(b.ended).not.toHaveBeenCalled();
    expect(a.ended).not.toHaveBeenCalled();
    expect(store.getItem(SESSION_KEY)).not.toBeNull();
  });

  it('a browser that refuses writes does not turn every sign-in into "session ended"', async () => {
    const store = memory();
    store.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    const { k, ended } = keeper(vi.fn(), store);
    k.begin(acct());
    expect(await k.token()).toBe('access-1');
    k.touch();
    expect(ended).not.toHaveBeenCalled();
  });

  it('a demo account has nothing to cancel', () => {
    const { k, revoke } = keeper();
    k.begin({ token: 'mock-manager', expiresAt: T0 + 1000 });
    k.end('signed-out');
    expect(revoke).not.toHaveBeenCalled();
  });
});

describe('staying signed in', () => {
  it('keeps only the refresh token on the device, never the access token or a password', () => {
    const { k, store } = keeper();
    k.begin(acct());
    const raw = store.getItem(SESSION_KEY) ?? '';
    expect(raw).toContain('refresh-1');
    expect(raw).not.toContain('access-1');
    expect([...store.data.keys()]).toEqual([SESSION_KEY]);
  });

  it('keeps nothing for a demo account (no refresh token)', () => {
    const { k, store } = keeper();
    k.begin({ token: 'mock-manager', expiresAt: T0 + 1000 });
    expect(store.data.size).toBe(0);
  });

  it('opens again after a restart: trades the refresh token for a new session and keeps the new one', async () => {
    const first = keeper();
    first.k.begin(acct());
    const refresh = vi.fn(() =>
      Promise.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2' })),
    );
    const second = keeper(refresh, first.store, first.clock);
    const out = await second.k.restore();
    expect(out).toMatchObject({ k: 'account', account: { token: 'access-2' } });
    expect(refresh).toHaveBeenCalledWith('refresh-1');
    expect(first.store.getItem(SESSION_KEY)).toContain('refresh-2');
    expect(first.store.getItem(SESSION_KEY)).not.toContain('refresh-1');
  });

  it('trades a refresh token once, however many times the restore is asked for', async () => {
    const first = keeper();
    first.k.begin(acct());
    const refresh = vi.fn(() => Promise.resolve(acct({ refreshToken: 'refresh-2' })));
    const second = keeper(refresh, first.store, first.clock);
    const [a, b] = await Promise.all([second.k.restore(), second.k.restore()]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('restores nothing when nobody was signed in', async () => {
    const { k, refresh } = keeper();
    expect(await k.restore()).toEqual({ k: 'none' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('ends a session left idle too long, without calling the server', async () => {
    const first = keeper();
    first.k.begin(acct());
    first.clock.t += IDLE_LIMIT_MS + 1;
    const second = keeper(vi.fn(), first.store, first.clock);
    expect(await second.k.restore()).toEqual({ k: 'none' });
    expect(second.refresh).not.toHaveBeenCalled();
    expect(first.store.data.size).toBe(0);
  });

  it('ends the session when the server no longer knows the refresh token', async () => {
    const first = keeper();
    first.k.begin(acct());
    const refresh = vi.fn(() => Promise.reject(new SessionOver('gone')));
    const second = keeper(refresh, first.store, first.clock);
    expect(await second.k.restore()).toEqual({ k: 'ended' });
    expect(first.store.data.size).toBe(0);
  });

  it('keeps the session when the restore only failed for lack of internet', async () => {
    const first = keeper();
    first.k.begin(acct());
    const refresh = vi.fn(() => Promise.reject(new Error('Auth server unreachable')));
    const second = keeper(refresh, first.store, first.clock);
    expect(await second.k.restore()).toEqual({ k: 'offline' });
    expect(first.store.getItem(SESSION_KEY)).toContain('refresh-1');
  });

  it('treats a garbled stored value as signed out', async () => {
    const { k, store, refresh } = keeper();
    store.setItem(SESSION_KEY, '{"refreshToken": 5}');
    expect(await k.restore()).toEqual({ k: 'none' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('works with no storage at all (a browser that refuses it)', async () => {
    const k = new SessionKeeper({
      store: null,
      now: () => T0,
      refresh: vi.fn(),
      onEnded: vi.fn(),
    });
    k.begin(acct());
    expect(await k.token()).toBe('access-1');
    expect(await k.restore()).toEqual({ k: 'none' });
  });
});

describe('the token on each call', () => {
  it('is the current one while it has time left', async () => {
    const { k, refresh } = keeper();
    k.begin(acct());
    expect(await k.token()).toBe('access-1');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('is renewed just before it runs out, once for calls made together', async () => {
    const refresh = vi.fn(() =>
      Promise.resolve(acct({ token: 'access-2', refreshToken: 'refresh-2' })),
    );
    const { k, clock, store } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 3600_000 - REFRESH_AHEAD_MS + 1;
    const tokens = await Promise.all([k.token(), k.token(), k.token()]);
    expect(tokens).toEqual(['access-2', 'access-2', 'access-2']);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(store.getItem(SESSION_KEY)).toContain('refresh-2');
  });

  it('ends the session, and says so, when the renewal is refused', async () => {
    const refresh = vi.fn(() => Promise.reject(new SessionOver('revoked')));
    const { k, clock, ended, store } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 3600_000;
    expect(await k.token()).toBeNull();
    expect(ended).toHaveBeenCalledWith('expired');
    expect(store.data.size).toBe(0);
  });

  it('keeps the session when the renewal cannot reach the server', async () => {
    const refresh = vi.fn(() => Promise.reject(new Error('Auth server unreachable')));
    const { k, clock, ended, store } = keeper(refresh);
    k.begin(acct());
    clock.t = T0 + 3600_000;
    expect(await k.token()).toBe('access-1');
    expect(ended).not.toHaveBeenCalled();
    expect(store.getItem(SESSION_KEY)).toContain('refresh-1');
  });
});

describe('signing out and a session that ended', () => {
  it('forgets the session and the chosen place, and nothing else on the device', () => {
    const { k, store } = keeper();
    store.setItem('tamal.outbox.unsent', 'a sale not yet sent');
    k.begin(acct());
    k.choosePlace('loc-1');
    expect(store.getItem(PLACE_KEY)).toBe('loc-1');
    k.end('signed-out');
    expect([...store.data.keys()]).toEqual(['tamal.outbox.unsent']);
    expect(store.getItem('tamal.outbox.unsent')).toBe('a sale not yet sent');
  });

  it('a rejected token (a 401 on a call) ends the session and tells the screen why', () => {
    const { k, ended } = keeper();
    k.begin(acct());
    k.end('expired');
    expect(ended).toHaveBeenCalledWith('expired');
  });

  it('does not call the screen back for a sign-out the person chose', () => {
    const { k, ended } = keeper();
    k.begin(acct());
    k.end('signed-out');
    expect(ended).not.toHaveBeenCalled();
  });
});
