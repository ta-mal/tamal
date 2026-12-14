import { type Account, SessionOver } from './account';

/**
 * Keeps the manager's account session across restarts (#140).
 *
 * What is stored, and where: the refresh token and the time the app was last used, in the
 * browser's own storage for this site. The access token is never stored (it is made again from
 * the refresh token when the app opens), and neither is the password. A web page has no
 * hardware-backed store; the native shells (#137) keep this in the Keychain / Keystore. So
 * the risk is bounded instead: a session left unused for `IDLE_LIMIT_MS` is dropped without
 * asking the server, and signing out removes it.
 *
 * Nothing here touches the tablet's local database or its outbox: a session that ends never
 * costs unsynced work, which belongs to the paired device and not to this account.
 */

export const SESSION_KEY = 'tamal.manager.session';
export const PLACE_KEY = 'tamal.manager.place';
/** Not opened for this long: the next opening asks for the password again. */
export const IDLE_LIMIT_MS = 12 * 3600_000;
/** An access token is renewed when it has less than this left. */
export const REFRESH_AHEAD_MS = 60_000;
/** The "last used" time is written at most this often. */
const TOUCH_EVERY_MS = 60_000;

export interface KeyValueStore {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/** Why a session ended on its own: the server turned the session down. */
export type EndReason = 'signed-out' | 'expired';

export type Restored =
  { k: 'none' } | { k: 'account'; account: Account } | { k: 'ended' } | { k: 'offline' };

interface Deps {
  /** null: the browser refuses storage, so nothing is kept. */
  store: KeyValueStore | null;
  now: () => number;
  refresh: (refreshToken: string) => Promise<Account>;
  /** Called when the session ended without the person asking (not for `signed-out`). */
  onEnded: (reason: EndReason) => void;
}

export class SessionKeeper {
  private account: Account | null = null;
  private renewing: Promise<Account> | null = null;
  private restoring: Promise<Restored> | null = null;
  private touched = 0;

  constructor(private readonly deps: Deps) {}

  /** A new sign-in. Demo accounts (no refresh token) are kept in memory only. */
  begin(account: Account): void {
    this.account = account;
    this.deps.store?.removeItem(PLACE_KEY); // another person may be signing in
    this.save(account.refreshToken);
  }

  /** The session of a previous run, traded for a fresh one. */
  restore(): Promise<Restored> {
    // One trade at a time: a refresh token is used up by its first trade (React's strict mode
    // and a double tap on "retry" both call this twice).
    this.restoring ??= this.restoreOnce().finally(() => {
      this.restoring = null;
    });
    return this.restoring;
  }

  private async restoreOnce(): Promise<Restored> {
    const stored = this.load();
    if (stored === null) return { k: 'none' };
    let account: Account;
    try {
      account = await this.deps.refresh(stored);
    } catch (error) {
      if (error instanceof SessionOver) {
        this.forget();
        return { k: 'ended' };
      }
      return { k: 'offline' };
    }
    this.account = account;
    this.save(account.refreshToken);
    return { k: 'account', account };
  }

  /** The access token for the next call; renewed first when it is about to run out. */
  async token(): Promise<string | null> {
    const current = this.account;
    if (current === null) return null;
    if (
      current.refreshToken === undefined ||
      current.expiresAt - this.deps.now() > REFRESH_AHEAD_MS
    ) {
      return current.token;
    }
    try {
      this.renewing ??= this.deps.refresh(current.refreshToken).finally(() => {
        this.renewing = null;
      });
      const next = await this.renewing;
      if (this.account === current) {
        this.account = next;
        this.save(next.refreshToken);
      }
      return this.account?.token ?? null;
    } catch (error) {
      if (error instanceof SessionOver) {
        this.end('expired');
        return null;
      }
      // No internet right now: the call goes out with the token it has and fails on its own.
      return current.token;
    }
  }

  /** The person is using the app: moves the idle clock on (at most once a minute). */
  touch(): void {
    const now = this.deps.now();
    if (this.account?.refreshToken === undefined || now - this.touched < TOUCH_EVERY_MS) return;
    this.save(this.account.refreshToken);
  }

  choosePlace(id: string): void {
    this.deps.store?.setItem(PLACE_KEY, id);
  }

  chosenPlace(): string | null {
    return this.deps.store?.getItem(PLACE_KEY) ?? null;
  }

  forgetPlace(): void {
    this.deps.store?.removeItem(PLACE_KEY);
  }

  /** Forgets the session and the chosen place, and nothing else. */
  end(reason: EndReason): void {
    const had = this.account !== null;
    this.account = null;
    this.renewing = null;
    this.forget();
    if (reason !== 'signed-out' && had) this.deps.onEnded(reason);
  }

  private forget(): void {
    this.deps.store?.removeItem(SESSION_KEY);
    this.deps.store?.removeItem(PLACE_KEY);
  }

  private save(refreshToken: string | undefined): void {
    const store = this.deps.store;
    if (store === null) return;
    if (refreshToken === undefined) {
      store.removeItem(SESSION_KEY);
      return;
    }
    this.touched = this.deps.now();
    try {
      store.setItem(SESSION_KEY, JSON.stringify({ refreshToken, lastUsed: this.touched }));
    } catch {
      // Storage full or refused: the session still works until the page closes.
    }
  }

  private load(): string | null {
    const raw = this.deps.store?.getItem(SESSION_KEY) ?? null;
    if (raw === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      this.forget();
      return null;
    }
    const v = value as { refreshToken?: unknown; lastUsed?: unknown } | null;
    if (
      typeof v?.refreshToken !== 'string' ||
      typeof v.lastUsed !== 'number' ||
      this.deps.now() - v.lastUsed > IDLE_LIMIT_MS
    ) {
      this.forget();
      return null;
    }
    return v.refreshToken;
  }
}

/** The page's own storage, or null where the browser refuses it. */
export function pageStore(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
