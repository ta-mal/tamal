/**
 * The manager's account session, until #140 brings the real sign-in (with refresh and a location
 * picker). For now it lives in memory only: leaving the manager's side, or a reload, signs out,
 * so a manager who signs in on a shared tablet and walks away leaves nothing behind.
 *
 * - `password`: Supabase Auth's password sign-in, through the dev server (which adds the
 *   project's public key on the way), against a real API.
 * - `demo`: the mock API's demo accounts (`mock-manager`, `mock-owner`). Never a real server.
 */
// TODO: #140 keep the session in the platform's protected store with a short idle timeout.

import { S } from '../strings';

export interface Account {
  token: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
}

export class BadLogin extends Error {
  override name = 'BadLogin';
}

/** The hosted build was made without the sign-in project's address or public key (#642). */
export class NotSetUp extends Error {
  override name = 'NotSetUp';
}

/** What the sign-in form tells the manager for a failed attempt. */
export function signInErrorText(err: unknown): string {
  if (err instanceof BadLogin) return S.manager.badLogin;
  if (err instanceof NotSetUp) return S.manager.notSetUp;
  return S.pairing.offline;
}

export async function signInWithPassword(email: string, password: string): Promise<Account> {
  // The hosted build calls Supabase Auth itself with the project's public key (#618); in
  // development both constants are empty and the dev server passes `/auth/v1` on.
  if (__TAMAL_HOSTED__ && (__TAMAL_AUTH_URL__ === '' || __TAMAL_AUTH_KEY__ === '')) {
    throw new NotSetUp('Sign-in is not set up');
  }
  let response: Response;
  try {
    response = await fetch(`${__TAMAL_AUTH_URL__}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(__TAMAL_AUTH_KEY__ === '' ? {} : { apikey: __TAMAL_AUTH_KEY__ }),
      },
      body: JSON.stringify({ email, password }),
    });
  } catch (cause) {
    throw new Error('Auth server unreachable', { cause });
  }
  if (response.status === 400 || response.status === 401) throw new BadLogin('Bad login');
  if (!response.ok) throw new Error(`Auth answered ${response.status}`);
  const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof body.access_token !== 'string' || typeof body.expires_in !== 'number') {
    throw new Error('Auth answered without a token');
  }
  return { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
}

export function demoAccount(role: 'manager' | 'owner'): Account {
  return { token: `mock-${role}`, expiresAt: Date.now() + 8 * 3600_000 };
}
