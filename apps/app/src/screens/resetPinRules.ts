import { isApiError, type Staff } from '@tamal/api-client';
import type { Account } from '../manager/account';
import { checkPin, isPinTaken, peopleAt } from '../modules/admin/staff';
import { clock, S } from '../strings';

/**
 * #1990 "pin-cuenta" (proposed, recommended default, 2026-12-28, waiter loop r97): the rules of
 * "Pide a un gerente" on the lock screen, with no screen in them. A manager signs in with their
 * own account (never a PIN: a PIN never changes people, T7 and contract 5.7), picks a person of
 * this location and types the new PIN twice; the session ends right after.
 */

/** With no touch for this long the manager's session ends and the lock screen is back. */
export const RESET_IDLE_MS = 120_000;

/**
 * The people this account may give a new PIN at this location: active, working here, and
 * `editable` for the account (the server's rule; it checks the write again). By name, with the
 * person who was locked out first.
 */
export function resettable(
  staff: readonly Staff[],
  locationId: string,
  lockedId: string | null,
): Staff[] {
  const mine = peopleAt(staff, locationId, 'active').filter((p) => p.editable);
  const locked = mine.find((p) => p.id === lockedId);
  return locked === undefined ? mine : [locked, ...mine.filter((p) => p !== locked)];
}

/** A new PIN typed twice: nothing wrong, or the staff screen's words for what is. */
export function resetPinProblem(pin: string, again: string): string | null {
  const checked = checkPin(pin, again);
  if (checked === 'format') return S.admin.staff.pinFormat;
  if (checked === 'mismatch') return S.admin.staff.pinMismatch;
  return null;
}

/**
 * Why a save of the new PIN failed, and what the screen does about it:
 * - `signedOut`: the session is over (401); back to the sign-in.
 * - `pin`: an active colleague already uses that PIN; type another one.
 * - `stale`: the person is gone or changed meanwhile (404, 409); the list is read again.
 * - `offline`: no answer; the PIN stays typed, so a retry is the same request.
 * - `other`: anything else (403, 429 with its wait, a server error).
 */
export type ResetFailure =
  { kind: 'signedOut' } | { kind: 'pin' | 'stale' | 'offline' | 'other'; text: string };

export function resetFailure(error: unknown): ResetFailure {
  if (!isApiError(error)) return { kind: 'other', text: S.admin.common.saveError };
  if (error.unreachable) return { kind: 'offline', text: S.admin.common.saveError };
  if (error.status === 401) return { kind: 'signedOut' };
  if (isPinTaken(error)) return { kind: 'pin', text: error.messageEs };
  if (error.status === 404 || error.status === 409) {
    return { kind: 'stale', text: S.admin.staff.gone };
  }
  if (error.status === 403) return { kind: 'other', text: S.admin.staff.notYours };
  if (error.status === 429 && error.retryAfterSeconds !== null) {
    return { kind: 'other', text: S.lock.resetRetry(clock(error.retryAfterSeconds * 1000)) };
  }
  return { kind: 'other', text: error.messageEs };
}

/**
 * The manager's account session while "Pide a un gerente" is open: in memory only (never the
 * manager side's `SessionKeeper` and its stored keys), ended as soon as the PIN is saved, on
 * Cancelar, on leaving and after the idle time. Ending forgets the token first, then cancels the
 * session at the server; a cancel that fails still leaves nothing here. The mock's demo accounts
 * (no refresh token) have no server session to cancel: they are only forgotten. Once `close`d, a
 * sign-in that lands late is cancelled at once and never held.
 */
export class ManagerHold {
  private account: Account | null = null;
  private closed = false;

  constructor(private readonly revoke: (accessToken: string) => Promise<void>) {}

  /** Holds a new session; false (and cancelled) when the flow is already closed. */
  hold(account: Account): boolean {
    if (this.closed) {
      void this.cancel(account);
      return false;
    }
    if (this.account !== null) void this.cancel(this.account);
    this.account = account;
    return true;
  }

  token(): string | null {
    return this.account?.token ?? null;
  }

  /** Forgets the session now and cancels it at the server. Never throws. */
  async end(): Promise<void> {
    const held = this.account;
    this.account = null;
    if (held !== null) await this.cancel(held);
  }

  /** `end`, and no later sign-in is held: the flow is over. */
  async close(): Promise<void> {
    this.closed = true;
    await this.end();
  }

  private async cancel(account: Account): Promise<void> {
    if (account.refreshToken === undefined) return;
    try {
      await this.revoke(account.token);
    } catch {
      // No internet or a busy server: the session is already gone from this tablet (nothing here
      // holds either token), its access token runs out within the hour and its refresh token
      // stays live at the server until it expires (accepted, docs/decisions/pos-sync.md #1990).
    }
  }
}
