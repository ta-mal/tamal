/**
 * The manager's account session (#140).
 *
 * - `password`: Supabase Auth's password sign-in, through the dev server (which adds the
 *   project's public key on the way), against a real API. The session is kept across restarts by
 *   `SessionKeeper` (sessionKeeper.ts): only the refresh token is stored, and it is traded for a
 *   new access token when the app opens and shortly before each one runs out.
 * - `demo`: the mock API's demo accounts (`mock-manager`, `mock-owner`). Never a real server,
 *   never kept: a reload signs out.
 */

import { S } from '../strings';

export interface Account {
  token: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
  /** Absent for a demo account. Never shown, logged or put in a URL. */
  refreshToken?: string;
}

export class BadLogin extends Error {
  override name = 'BadLogin';
}

/** The hosted build was made without the sign-in project's address or public key (#642). */
export class NotSetUp extends Error {
  override name = 'NotSetUp';
}

/** The server no longer accepts this session (revoked, used up or unknown): sign in again. */
export class SessionOver extends Error {
  override name = 'SessionOver';
}

/** What the sign-in form tells the manager for a failed attempt. */
export function signInErrorText(err: unknown): string {
  if (err instanceof BadLogin) return S.manager.badLogin;
  if (err instanceof NotSetUp) return S.manager.notSetUp;
  return S.pairing.offline;
}

async function grant(
  grantType: 'password' | 'refresh_token',
  body: Record<string, string>,
): Promise<Account> {
  // The hosted build calls Supabase Auth itself with the project's public key (#618); in
  // development both constants are empty and the dev server passes `/auth/v1` on.
  if (__TAMAL_HOSTED__ && (__TAMAL_AUTH_URL__ === '' || __TAMAL_AUTH_KEY__ === '')) {
    throw new NotSetUp('Sign-in is not set up');
  }
  let response: Response;
  try {
    response = await fetch(`${__TAMAL_AUTH_URL__}/auth/v1/token?grant_type=${grantType}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(__TAMAL_AUTH_KEY__ === '' ? {} : { apikey: __TAMAL_AUTH_KEY__ }),
      },
      body: JSON.stringify(body),
    });
  } catch (cause) {
    throw new Error('Auth server unreachable', { cause });
  }
  if (grantType === 'password' && (response.status === 400 || response.status === 401)) {
    throw new BadLogin('Bad login');
  }
  // A refresh the server turns down (not a busy or broken server) ends the session for good.
  if (grantType === 'refresh_token' && [400, 401, 403].includes(response.status)) {
    throw new SessionOver('Session is over');
  }
  if (!response.ok) throw new Error(`Auth answered ${response.status}`);
  const answer = (await response.json()) as {
    access_token?: unknown;
    expires_in?: unknown;
    refresh_token?: unknown;
  };
  if (typeof answer.access_token !== 'string' || typeof answer.expires_in !== 'number') {
    throw new Error('Auth answered without a token');
  }
  return {
    token: answer.access_token,
    expiresAt: Date.now() + answer.expires_in * 1000,
    ...(typeof answer.refresh_token === 'string' ? { refreshToken: answer.refresh_token } : {}),
  };
}

export function signInWithPassword(email: string, password: string): Promise<Account> {
  return grant('password', { email, password });
}

/** A new session for a refresh token. Throws `SessionOver` when the server refuses it. */
export function refreshSession(refreshToken: string): Promise<Account> {
  return grant('refresh_token', { refresh_token: refreshToken });
}

/**
 * Cancels this one session at Supabase (`scope=local`: the manager's other devices stay in), so
 * a token copied before signing out stops working. Throws `RevokeNotDone` when it could not be
 * done now (no internet, a server error), so the caller can try again later.
 */
export async function revokeSession(accessToken: string): Promise<void> {
  if (__TAMAL_HOSTED__ && (__TAMAL_AUTH_URL__ === '' || __TAMAL_AUTH_KEY__ === '')) return;
  try {
    const response = await fetch(`${__TAMAL_AUTH_URL__}/auth/v1/logout?scope=local`, {
      method: 'POST',
      // Survives the tab closing right after Salir.
      keepalive: true,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(__TAMAL_AUTH_KEY__ === '' ? {} : { apikey: __TAMAL_AUTH_KEY__ }),
      },
    });
    // Any other answer (a 401 too: the session is already gone) leaves nothing to retry.
    if (response.status >= 500 || response.status === 429) throw new RevokeNotDone();
  } catch (error) {
    // No internet, or the server could not do it now: the caller keeps the cancel for later, and
    // the session still ends on this device.
    throw error instanceof RevokeNotDone ? error : new RevokeNotDone();
  }
}

/** The cancel did not reach the server's session: try again later. */
export class RevokeNotDone extends Error {
  override name = 'RevokeNotDone';
}

export function demoAccount(role: 'manager' | 'owner'): Account {
  return { token: `mock-${role}`, expiresAt: Date.now() + 8 * 3600_000 };
}
