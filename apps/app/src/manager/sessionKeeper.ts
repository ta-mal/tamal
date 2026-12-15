import { type Account, SessionOver } from './account';

/**
 * Keeps the manager's account session across restarts (#140).
 *
 * What is stored, and where: the refresh token and the time the app was last used, in the
 * browser's own storage for this site. The access token is never stored (it is made again from
 * the refresh token when the app opens), and neither is the password. A web page has no
 * hardware-backed store (so the token sits in localStorage); the native shells (#137) must keep
 * it in the Keychain / Keystore instead. So
 * the risk is bounded instead: a session left unused for `IDLE_LIMIT_MS` is dropped (when the app
 * opens and while it stays open), signing out removes it here and at the server, and a sign-out
 * in another tab ends this one.
 *
 * A sign-out that could not reach the server yet (no internet, or the access token had run out and
 * needed a renewal first) leaves the refresh token under `CANCEL_KEY` until the cancel is done,
 * which the next opening or sign-in finishes. It is the same secret as the session, kept only
 * as long as the server may still honour it.
 *
 * The chosen location is only a screen default: the API decides which locations an account may
 * use (#857), so a value edited in storage opens nothing.
 *
 * Nothing here touches the tablet's local database or its outbox: a session that ends never
 * costs unsynced work, which belongs to the paired device and not to this account.
 */

export const SESSION_KEY = 'tamal.manager.session';
export const PLACE_KEY = 'tamal.manager.place';
/** A session signed out on this device whose cancel at the server is not done yet. */
export const CANCEL_KEY = 'tamal.manager.cancel';
/** A 401 on a token made less than this long ago is not retried: the server means it. */
const FRESH_TOKEN_MS = 10_000;
/** After a renewal a 401 forced, a new 401 this soon means the server really refuses the account. */
const AFTER_REJECT_MS = 300_000;
const MAX_CANCELS = 20;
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

/** A signed-out session whose cancel at the server is still to do. */
interface Cancel {
  refreshToken: string;
  at: number;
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
  private cancelling: Promise<void> | null = null;
  /** When the access token held was made (a sign-in, a restore or a renewal). */
  private issuedAt = 0;
  /** The held token came from a renewal that a 401 forced. */
  private issuedByReject = false;
  /** The sign-in id of the session the offline screen is about. */
  private offlineSid: string | null = null;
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
    this.issuedAt = this.lastUsed;
    this.issuedByReject = false;
    this.deps.store?.removeItem(PLACE_KEY); // another person may be signing in
    this.save(account.refreshToken);
    void this.settleCancel(); // online now: finish an earlier sign-out's cancel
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
    void this.settleCancel(); // every opening finishes an earlier sign-out's cancel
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
        if (this.savedSid() === stored.sid) this.forget(); // not another person's sign-in
        return { k: 'ended' };
      }
      this.offlineSid = stored.sid;
      return { k: 'offline' };
    }
    // The trade took time: a sign-out in another tab, or another person's sign-in, may have
    // happened meanwhile. What is saved now is theirs to keep, so this restore saves nothing,
    // and the session it just made is cancelled instead of left alive.
    const now = this.savedSid();
    if (now !== stored.sid) {
      if (now === null) this.forget();
      void this.cancelUnused(account);
      return { k: 'none' };
    }
    this.account = account;
    this.sid = stored.sid;
    this.takenOver = false;
    this.lastUsed = this.deps.now(); // opening the app is use
    this.issuedAt = this.lastUsed;
    this.issuedByReject = false;
    this.save(account.refreshToken);
    return { k: 'account', account };
  }

  /** A session made and then not wanted: cancelled at the server, or kept for a later cancel. */
  private async cancelUnused(account: Account): Promise<void> {
    if (account.refreshToken === undefined) return;
    try {
      await this.deps.revoke?.(account.token);
    } catch {
      this.addCancel(account.refreshToken);
    }
  }

  /**
   * The offline screen's "Entrar con mi contraseña": the session goes, its cancel waits for
   * internet. Only the session that screen was about: if another person signed in meanwhile in
   * another tab, theirs stays.
   */
  leaveOffline(): void {
    const stored = this.parse();
    if (stored?.sid !== this.offlineSid) return;
    this.addCancel(stored.refreshToken);
    this.forget();
  }

  /** Finishes the cancel of a session signed out earlier, when it could not be done then. */
  settleCancel(): Promise<void> {
    this.cancelling ??= this.settleCancelOnce().finally(() => {
      this.cancelling = null;
    });
    return this.cancelling;
  }

  private async settleCancelOnce(): Promise<void> {
    for (const item of this.pendingCancels()) {
      let tracked = item.refreshToken;
      try {
        const next = await this.deps.refresh(tracked);
        if (next.refreshToken !== undefined) {
          this.swapCancel(tracked, next.refreshToken);
          tracked = next.refreshToken;
        }
        await this.deps.revoke?.(next.token);
        this.dropCancel(tracked);
      } catch (error) {
        // No internet yet: the next opening tries again, but not for ever. An entry older than
        // the idle limit gets this one try and is then dropped from storage: a live token kept
        // longer on a shared device is a worse risk than a session left to the server.
        const old = this.deps.now() - item.at > IDLE_LIMIT_MS;
        if (!(error instanceof SessionOver) && !old) return;
        this.dropCancel(tracked);
      }
    }
  }

  /** The sessions waiting for their cancel, oldest first. Anything unreadable is removed. */
  private pendingCancels(): Cancel[] {
    const raw = this.deps.store?.getItem(CANCEL_KEY) ?? null;
    if (raw === null) return [];
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
    const list: Cancel[] = [];
    if (Array.isArray(value)) {
      for (const v of value as { refreshToken?: unknown; at?: unknown }[]) {
        if (typeof v.refreshToken === 'string' && typeof v.at === 'number') {
          list.push({ refreshToken: v.refreshToken, at: v.at });
        }
      }
    }
    if (list.length === 0) {
      try {
        this.deps.store?.removeItem(CANCEL_KEY);
      } catch {
        // Storage refused: nothing more to do.
      }
    }
    return list;
  }

  private writeCancels(list: Cancel[]): void {
    const store = this.deps.store;
    if (store === null) return;
    try {
      if (list.length === 0) store.removeItem(CANCEL_KEY);
      else store.setItem(CANCEL_KEY, JSON.stringify(list.slice(-MAX_CANCELS)));
    } catch {
      // Storage refused: the cancel is best effort.
    }
  }

  private addCancel(refreshToken: string): void {
    const list = this.pendingCancels();
    if (list.some((c) => c.refreshToken === refreshToken)) return;
    this.writeCancels([...list, { refreshToken, at: this.deps.now() }]);
  }

  private swapCancel(from: string, to: string): void {
    this.writeCancels(
      this.pendingCancels().map((c) => (c.refreshToken === from ? { ...c, refreshToken: to } : c)),
    );
  }

  private dropCancel(refreshToken: string): void {
    this.writeCancels(this.pendingCancels().filter((c) => c.refreshToken !== refreshToken));
  }

  /** Whose session is saved: its sign-in id, or null when none is. */
  private savedSid(): string | null {
    return this.parse()?.sid ?? null;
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
      const next = await this.renew(fresh.refreshToken);
      if (this.account === fresh && !this.install(next)) return null;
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

  /**
   * The server answered 401 to a call. One renewal first, since the token may only have been out
   * of date (a renewal that failed earlier for lack of internet leaves it so). Ends the session only
   * when the server refuses the renewal; with no internet it keeps the session: `unreachable`.
   */
  async rejected(used: string | null = null): Promise<Account | 'ended' | 'unreachable'> {
    const current = this.account;
    if (current === null) return 'ended';
    if (current.refreshToken === undefined) {
      this.end('expired');
      return 'ended';
    }
    // The call went out with an older token than the one held: a renewal came since, so this
    // 401 says nothing about the new token.
    if (used !== null && used !== current.token) return current;
    const joining = this.renewing !== null; // a renewal already under way is the one retry
    const window = this.issuedByReject ? AFTER_REJECT_MS : FRESH_TOKEN_MS;
    if (!joining && this.deps.now() - this.issuedAt < window) {
      this.end('expired'); // a token just made and still refused: the server means it
      return 'ended';
    }
    if (!this.alive()) {
      this.end('expired');
      return 'ended';
    }
    const held = this.account;
    if (held?.refreshToken === undefined) return 'ended';
    try {
      const next = await this.renew(held.refreshToken);
      if (this.account === null) return 'ended';
      // Another caller of the same renewal may have installed it already.
      if (this.account.token !== held.token) return this.account;
      return this.install(next, true) ? next : 'ended';
    } catch (error) {
      if (error instanceof SessionOver) {
        this.end('expired');
        return 'ended';
      }
      return 'unreachable';
    }
  }

  /** One renewal at a time, shared by every caller. */
  private renew(refreshToken: string): Promise<Account> {
    if (this.renewing === null) {
      const trade: Promise<Account> = this.deps.refresh(refreshToken).finally(() => {
        // Not a newer renewal, started after a sign-out and a new sign-in.
        if (this.renewing === trade) this.renewing = null;
      });
      this.renewing = trade;
    }
    return this.renewing;
  }

  /** A renewed session replaces the held one, unless another sign-in took the storage over. */
  private install(next: Account, byReject = false): boolean {
    if (!this.adoptStored()) {
      this.end('expired');
      return false;
    }
    this.account = next;
    this.issuedAt = this.deps.now();
    this.issuedByReject = byReject;
    this.save(next.refreshToken);
    return true;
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
    if (this.account === null) return;
    // Another person's sign-in owns the storage now: the place is not theirs to receive.
    if (!this.adoptStored()) {
      this.end('expired');
      return;
    }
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
    // Nothing held: a late call must not remove what another sign-in saved since.
    if (this.account === null) return;
    if (reason === 'signed-out') this.adoptStored();
    const had = this.account;
    this.account = null;
    this.renewing = null;
    // A takeover leaves storage to the other sign-in; this tab only lets go of its own.
    if (this.takenOver) this.persisted = false;
    else this.forget();
    this.takenOver = false;
    if (reason === 'signed-out') {
      if (had.refreshToken !== undefined) void this.revokeNow(had, had.refreshToken);
    } else {
      this.deps.onEnded(reason);
    }
  }

  /** Best effort: with no internet the session still ends on this device. */
  private async revokeNow(had: Account, refreshToken: string): Promise<void> {
    let tracked = refreshToken;
    try {
      let token = had.token;
      if (had.expiresAt - this.deps.now() <= REFRESH_AHEAD_MS) {
        // An access token left unused for an hour is out of date: the server would turn it down.
        // The renewal replaces the refresh token, so it is kept in storage first and after, and
        // a tab that closes in between leaves the next opening to finish the cancel.
        this.addCancel(tracked);
        const next = await this.deps.refresh(tracked);
        if (next.refreshToken !== undefined) {
          this.swapCancel(tracked, next.refreshToken);
          tracked = next.refreshToken;
        }
        token = next.token;
      }
      await this.deps.revoke?.(token);
      this.dropCancel(tracked);
    } catch (error) {
      if (error instanceof SessionOver) this.dropCancel(tracked);
      else this.addCancel(tracked); // no internet: the cancel waits for the next opening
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
