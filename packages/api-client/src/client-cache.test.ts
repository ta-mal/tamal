import { describe, expect, it } from 'vitest';
import { createApiClient } from './index';

/**
 * #1928: a browser that is offline may answer a GET from its HTTP cache (Firefox did, for a sync
 * pull whose URL had not changed), and the app then believes the server answered. Every call asks
 * for a fresh answer.
 */
describe('the cache', () => {
  it('asks the browser never to answer a call from its HTTP cache', async () => {
    const modes: (RequestCache | undefined)[] = [];
    const api = createApiClient({
      baseUrl: 'https://api.test',
      fetch: (_input, init) => {
        modes.push(init?.cache);
        return Promise.resolve(
          new Response('{}', { headers: { 'Content-Type': 'application/json' } }),
        );
      },
    });
    await api.call('getMe');
    await api.call('listMenuItems', { query: { q: 'taco' } });

    expect(modes).toEqual(['no-store', 'no-store']);
  });
});
