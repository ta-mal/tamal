import { afterEach, describe, expect, it, vi } from 'vitest';
import { S } from '../strings';
import {
  BadLogin,
  NotSetUp,
  refreshSession,
  SessionOver,
  signInErrorText,
  signInWithPassword,
} from './account';

const session = { access_token: 't', expires_in: 3600 };

function answer(status: number, body: unknown = session) {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function setup(hosted: boolean, url: string, key: string) {
  vi.stubGlobal('__TAMAL_HOSTED__', hosted);
  vi.stubGlobal('__TAMAL_AUTH_URL__', url);
  vi.stubGlobal('__TAMAL_AUTH_KEY__', key);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the manager password sign-in', () => {
  it('calls Supabase Auth itself with the public key in the hosted build', async () => {
    setup(true, 'https://proj.supabase.co', 'anon-public');
    const fetchMock = answer(200);

    const account = await signInWithPassword('a@b.mx', 'pw');

    expect(account.token).toBe('t');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://proj.supabase.co/auth/v1/token?grant_type=password');
    expect((init.headers as Record<string, string>).apikey).toBe('anon-public');
  });

  it('calls its own origin without a key in development (the dev server adds it)', async () => {
    setup(false, '', '');
    const fetchMock = answer(200);

    await signInWithPassword('a@b.mx', 'pw');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/auth/v1/token?grant_type=password');
    expect(init.headers).not.toHaveProperty('apikey');
  });

  it('says the sign-in is not set up, and calls nobody, when the hosted build has no key', async () => {
    setup(true, 'https://proj.supabase.co', '');
    const fetchMock = answer(200);

    await expect(signInWithPassword('a@b.mx', 'pw')).rejects.toThrow('not set up');
    await expect(signInWithPassword('a@b.mx', 'pw')).rejects.toBeInstanceOf(NotSetUp);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows each failure its own text: not set up, wrong login, no internet', () => {
    expect(signInErrorText(new NotSetUp('x'))).toBe(S.manager.notSetUp);
    expect(signInErrorText(new BadLogin('x'))).toBe(S.manager.badLogin);
    expect(signInErrorText(new Error('Auth server unreachable'))).toBe(S.pairing.offline);
  });

  it('keeps the refresh token the server sends with a sign-in', async () => {
    setup(true, 'https://proj.supabase.co', 'anon-public');
    answer(200, { ...session, refresh_token: 'r1' });
    expect((await signInWithPassword('a@b.mx', 'pw')).refreshToken).toBe('r1');
  });

  it('renews a session with the refresh token, in the body and never in the address', async () => {
    setup(true, 'https://proj.supabase.co', 'anon-public');
    const fetchMock = answer(200, { ...session, refresh_token: 'r2' });
    const account = await refreshSession('r1');
    expect(account).toMatchObject({ token: 't', refreshToken: 'r2' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://proj.supabase.co/auth/v1/token?grant_type=refresh_token');
    expect(url).not.toContain('r1');
    expect(JSON.parse(init.body as string)).toEqual({ refresh_token: 'r1' });
  });

  it('says the session is over only when the server turns the refresh down', async () => {
    setup(true, 'https://proj.supabase.co', 'anon-public');
    for (const status of [400, 401, 403]) {
      answer(status, { error: 'invalid_grant' });
      await expect(refreshSession('r1')).rejects.toBeInstanceOf(SessionOver);
    }
    for (const status of [429, 500, 503]) {
      answer(status, {});
      await expect(refreshSession('r1')).rejects.not.toBeInstanceOf(SessionOver);
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('offline'))),
    );
    await expect(refreshSession('r1')).rejects.not.toBeInstanceOf(SessionOver);
  });

  it('tells a wrong login from other failures', async () => {
    setup(true, 'https://proj.supabase.co', 'anon-public');
    answer(400, { error: 'invalid_credentials' });
    await expect(signInWithPassword('a@b.mx', 'bad')).rejects.toBeInstanceOf(BadLogin);
    answer(500, {});
    await expect(signInWithPassword('a@b.mx', 'pw')).rejects.not.toBeInstanceOf(BadLogin);
  });
});
