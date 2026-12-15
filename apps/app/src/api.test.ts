import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeApi } from './api';

/** The page's API client reports a 401 with the token that very call went out with (#857). */

function answer(status: number) {
  const fetchMock = vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify({ code: 'unauthorized', message: 'no', message_es: 'no' }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('window', { location: { origin: 'http://localhost:5173' } });
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('makeApi onUnauthorized', () => {
  it('is told the bearer token the failed call sent', async () => {
    answer(401);
    const seen: (string | null)[] = [];
    const api = makeApi({
      user: () => 'token-of-this-call',
      onUnauthorized: (t) => seen.push(t),
    });
    await expect(api.call('getMe')).rejects.toMatchObject({ status: 401 });
    expect(seen).toEqual(['token-of-this-call']);
  });

  it('is told null when the call went out with no token', async () => {
    answer(401);
    const seen: (string | null)[] = [];
    const api = makeApi({ user: () => null, onUnauthorized: (t) => seen.push(t) });
    await expect(api.call('getMe')).rejects.toMatchObject({ status: 401 });
    expect(seen).toEqual([null]);
  });

  it('is not called for any other answer', async () => {
    answer(403);
    const onUnauthorized = vi.fn();
    const api = makeApi({ user: () => 'tok', onUnauthorized });
    await expect(api.call('getMe')).rejects.toMatchObject({ status: 403 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('a client with no handler behaves as before', async () => {
    answer(401);
    const api = makeApi({ user: () => 'tok' });
    await expect(api.call('getMe')).rejects.toMatchObject({ status: 401 });
  });
});
