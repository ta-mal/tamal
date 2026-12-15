import { afterEach, describe, expect, it, vi } from 'vitest';
import { RevokeNotDone, revokeSession } from './account';

/** The cancel of a session at the server: what counts as done, and what is kept for later (#857). */

function hosted() {
  vi.stubGlobal('__TAMAL_HOSTED__', true);
  vi.stubGlobal('__TAMAL_AUTH_URL__', 'https://proj.supabase.co');
  vi.stubGlobal('__TAMAL_AUTH_KEY__', 'anon-public');
}

function answer(status: number) {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('revokeSession', () => {
  it('is done when the server answers, a 204 or a 401 (already gone) alike', async () => {
    hosted();
    const fetchMock = answer(204);
    await expect(revokeSession('access-1')).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://proj.supabase.co/auth/v1/logout?scope=local');
    expect(url).not.toContain('access-1'); // the token travels in a header, never the address
    answer(401);
    await expect(revokeSession('access-1')).resolves.toBeUndefined();
    expect(init.method).toBe('POST');
  });

  it('is not done with no internet, a server error or a busy server: the caller keeps it for later', async () => {
    hosted();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    await expect(revokeSession('access-1')).rejects.toBeInstanceOf(RevokeNotDone);
    for (const status of [500, 503, 429]) {
      answer(status);
      await expect(revokeSession('access-1')).rejects.toBeInstanceOf(RevokeNotDone);
    }
  });

  it('has nothing to cancel in a build with no sign-in set up', async () => {
    vi.stubGlobal('__TAMAL_HOSTED__', true);
    vi.stubGlobal('__TAMAL_AUTH_URL__', '');
    vi.stubGlobal('__TAMAL_AUTH_KEY__', '');
    const fetchMock = answer(204);
    await expect(revokeSession('access-1')).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
