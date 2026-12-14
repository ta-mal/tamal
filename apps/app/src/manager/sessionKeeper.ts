import { type Account, SessionOver } from './account';

/**
 * Keeps the manager's account session across restarts (#140).
 *
 * What is stored, and where: the refresh token and the time the app was last used, in the
 * browser's own storage for this site. The access token is never stored (it is made again from
 * the refresh token when the app opens), and neither is the password. A web page has no
 * hardware-backed store; the native shells (#137) keep this in the Keychain / Keystore. So
 * the risk is bounded instead: a session left unused for `IDLE_LIMIT_MS` is dropped (when the app
 * opens and while it stays open), signing out removes it here and at the server, and a sign-out
 * in another tab ends this one.
 *
 * Nothing here touches the tablet's local database or its outbox: a session that ends never
 * costs unsynced work, which belongs to the paired device and not to this account.
 */

export const SESSION_KEY = 'tamal.manager.session';
export const PLACE_KEY = 'tamal.manager.place';
/** Not used for this long: the next use asks for the password again. */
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

/** Why a session ended on its own: the server turned the session down, or it sat unused. */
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
  /** Cancels the session at the server (best effort) when the person signs out. */
  revoke?: (accessToken: string) => Promise<void>;
  /** A fresh id for each sign-in. Default: a random UUID. */
  newId?: () => string;
}

interface Stored {
  /** One per sign-in: tabs that share storage tell "my session, renewed" from "another person's". */
  sid: string;
  refreshToken: string;
  lastUsed: number;
}

export class SessionKeeper {
  private account: Account | null = null;
  private renewing: Promise<Account> | null = null;
  private restoring: Promise<Restored> | null = null;
  /** The last time a person used the app (a tap or a key), not a token renewal. */
  private lastUsed = 0;
  private saved = 0;
  /** The session is in storage (a write that failed leaves this false). */
  private persisted = false;
  private sid: string;
  private takenOver = false;

  constructor(private readonly deps: Deps) {
    this.sid = deps.newId?.() ?? crypto.randomUUID();
  }

  /** The storage event of another tab: its sign-out, or another person's sign-in, ends this one. */
  storageChanged(key: string | null, newValue: string | null): void {
    if (key !== null && key !== SESSION_KEY) return;
    if (this.account?.refreshToken === undefined) return;
    if (!this.adoptStored() || newValue === null) this.end('expired');
  }

  /** A new sign-in. Demo accounts (no refresh token) are kept in memory only. */
  begin(account: Account): void {
    this.account = account;
    this.sid = this.deps.newId?.() ?? crypto.randomUUID();
    this.takenOver = false;
    this.lastUsed = this.deps.now();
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

  // TODO: #857 a restore that finishes after a sign-out in another tab must not save the session again.
  private async restoreOnce(): Promise<Restored> {
    const stored = this.parse();
    if (stored === null || this.deps.now() - stored.lastUsed > IDLE_LIMIT_MS) {
      this.forget();
      return { k: 'none' };
    }
    let account: Account;
    try {
      account = await this.deps.refresh(stored.refreshToken);
    } catch (error) {
      if (error instanceof SessionOver) {
        this.forget();
        return { k: 'ended' };
      }
      return { k: 'offline' };
    }
    this.account = account;
    this.sid = stored.sid;
    this.takenOver = false;
    this.lastUsed = this.deps.now(); // opening the app is use
    this.save(account.refreshToken);
    return { k: 'account', account };
  }

  /** The access token for the next call; renewed first when it is about to run out. */
  async token(): Promise<string | null> {
    const current = this.account;
    if (current === null) return null;
    if (current.refreshToken === undefined) return current.token;
    if (!this.alive()) {
      this.end('expired');
      return null;
    }
    const fresh = this.account;
    if (fresh?.refreshToken === undefined) return null;
    if (fresh.expiresAt - this.deps.now() > REFRESH_AHEAD_MS) return fresh.token;
    try {
      this.renewing ??= this.deps.refresh(fresh.refreshToken).finally(() => {
        this.renewing = null;
      });
      const next = await this.renewing;
      if (this.account === fresh) {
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
      return fresh.token;
    }
  }

  /** A person is using the app: moves the idle clock on, unless it already ran out. */
  touch(): void {
    if (this.account?.refreshToken === undefined) return;
    if (!this.alive()) {
      this.end('expired');
      return;
    }
    const now = this.deps.now();
    this.lastUsed = now;
    if (now - this.saved >= TOUCH_EVERY_MS) this.save(this.account.refreshToken);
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
    // For a sign-out: the refresh token another tab renewed is the one the server still knows.
    if (reason === 'signed-out') this.adoptStored();
    const had = this.account;
    this.account = null;
    this.renewing = null;
    // A takeover leaves storage to the other sign-in; this tab only lets go of its own.
    if (this.takenOver) this.persisted = false;
    else this.forget();
    this.takenOver = false;
    if (reason === 'signed-out') {
      if (had?.refreshToken !== undefined) void this.revokeNow(had, had.refreshToken);
    } else if (had !== null) {
      this.deps.onEnded(reason);
    }
  }

  /** Best effort: with no internet the session still ends on this device. */
  private async revokeNow(had: Account, refreshToken: string): Promise<void> {
    try {
      // An access token left unused for an hour is out of date: the server would turn it down.
      const token =
        had.expiresAt - this.deps.now() > REFRESH_AHEAD_MS
          ? had.token
          : (await this.deps.refresh(refreshToken)).token;
      await this.deps.revoke?.(token);
    } catch {
      // Nothing more to do.
    }
  }

  /** Alive: not unused past the limit in any tab, and not signed out in another tab. */
  private alive(): boolean {
    if (!this.adoptStored()) return false;
    return this.deps.now() - this.lastUsed <= IDLE_LIMIT_MS;
  }

  /**
   * Another tab shares this storage. false: the session is gone from it (signed out there).
   * A renewed refresh token written there replaces the one held here, which that renewal used up.
   */
  private adoptStored(): boolean {
    if (this.deps.store === null || this.account === null) return true;
    const stored = this.parse();
    // Nothing was ever written (storage refused it): there is nothing another tab could remove.
    if (stored === null) return !this.persisted;
    // Another person signed in in another tab: this tab's session is no longer the saved one.
    // It ends without touching what that other sign-in saved.
    if (stored.sid !== this.sid) {
      this.takenOver = true;
      return false;
    }
    if (stored.refreshToken !== this.account.refreshToken) {
      this.account = { ...this.account, refreshToken: stored.refreshToken };
    }
    // Used in another tab meanwhile: that counts here too.
    this.lastUsed = Math.max(this.lastUsed, stored.lastUsed);
    return true;
  }

  private forget(): void {
    this.persisted = false;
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
    this.saved = this.deps.now();
    try {
      const value: Stored = { sid: this.sid, refreshToken, lastUsed: this.lastUsed };
      store.setItem(SESSION_KEY, JSON.stringify(value));
      this.persisted = true;
    } catch {
      // Storage full or refused: the session still works until the page closes.
    }
  }

  private parse(): Stored | null {
    const raw = this.deps.store?.getItem(SESSION_KEY) ?? null;
    if (raw === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
    const v = value as { sid?: unknown; refreshToken?: unknown; lastUsed?: unknown } | null;
    if (
      typeof v?.sid !== 'string' ||
      typeof v.refreshToken !== 'string' ||
      typeof v.lastUsed !== 'number'
    ) {
      return null;
    }
    return { sid: v.sid, refreshToken: v.refreshToken, lastUsed: v.lastUsed };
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
