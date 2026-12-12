/**
 * The manager's account session, until #140 brings the real sign-in (kept across restarts, with
 * refresh and a location picker). For now it lives in this tab only (`sessionStorage`) and ends
 * when it expires.
 *
 * - `password`: Supabase Auth's password sign-in, through the dev server (which adds the
 *   project's public key on the way), against a real API.
 * - `demo`: the mock API's demo accounts (`mock-manager`, `mock-owner`). Never a real server.
 */
// TODO: #140 keep the session across restarts in the platform's protected store, and refresh it.

export interface Account {
  token: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
}

const KEY = 'tamal-account';

export function loadAccount(now: number = Date.now()): Account | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Account | null;
    return v !== null && typeof v.token === 'string' && v.expiresAt > now ? v : null;
  } catch {
    return null;
  }
}

export function saveAccount(account: Account | null): void {
  if (account === null) sessionStorage.removeItem(KEY);
  else sessionStorage.setItem(KEY, JSON.stringify(account));
}

export class BadLogin extends Error {
  override name = 'BadLogin';
}

export async function signInWithPassword(email: string, password: string): Promise<Account> {
  let response: Response;
  try {
    response = await fetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
