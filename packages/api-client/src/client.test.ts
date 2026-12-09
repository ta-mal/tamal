import { describe, expect, it } from 'vitest';
import {
  ApiError,
  type ApiClientConfig,
  type AuthScheme,
  centavos,
  createApiClient,
  isApiError,
  newIdempotencyKey,
} from './index';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: BodyInit | null;
}

type Answer = Response | ((request: Sent) => Response | Promise<Response>);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** A client whose `fetch` records what was sent and gives the next prepared answer. */
function setup(answers: Answer[], config: Partial<ApiClientConfig> = {}) {
  const sent: Sent[] = [];
  const queue = [...answers];
  const api = createApiClient({
    baseUrl: 'https://api.test',
    fetch: async (input, init) => {
      const request: Sent = {
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: init?.body ?? null,
      };
      sent.push(request);
      const answer = queue.shift() ?? json({});
      return typeof answer === 'function' ? answer(request) : answer;
    },
    ...config,
  });
  return { api, sent };
}

/** Runs a call that must fail and gives back its `ApiError`. */
async function failure(call: Promise<unknown>): Promise<ApiError> {
  try {
    await call;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('The call did not fail.');
}

describe('the request', () => {
  it('builds the URL from the base, the path and the query', async () => {
    const { api, sent } = setup([], { baseUrl: 'https://api.test/' });
    await api.call('getMe');
    await api.call('getMenuItem', { path: { id: 'a/b c' }, query: { location_id: 'loc1' } });
    await api.call('listMenuItems', {
      query: { q: 'taco al pastor', include_inactive: true, limit: 20, cursor: null },
    });

    expect(sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      'GET https://api.test/v1/me',
      'GET https://api.test/v1/menu/items/a%2Fb%20c?location_id=loc1',
      'GET https://api.test/v1/menu/items?q=taco+al+pastor&include_inactive=true&limit=20',
    ]);
  });

  it('reads the base URL on every call, so a setting can change it', async () => {
    let base = 'http://one.test';
    const { api, sent } = setup([], { baseUrl: () => base });
    await api.call('getMe');
    base = 'http://two.test';
    await api.call('getMe');
    expect(sent.map((request) => request.url)).toEqual([
      'http://one.test/v1/me',
      'http://two.test/v1/me',
    ]);
  });

  it('sends the token of the scheme the operation asks for', async () => {
    const asked: AuthScheme[] = [];
    const { api, sent } = setup([], {
      getToken: (scheme) => {
        asked.push(scheme);
        return Promise.resolve(scheme === 'userAuth' ? 'session-token' : 'device-token');
      },
    });
    await api.call('getMe');
    await api.call('getPosSnapshot', { query: { location_id: 'loc1' } });
    await api.call('pairDevice', {
      body: {
        code: '123456',
        device_id: 'd1',
        name: 'Caja 1',
        platform: 'android',
        app_version: '0.1.0',
      },
    });

    expect(asked).toEqual(['userAuth', 'deviceAuth']);
    expect(sent.map((request) => request.headers.get('Authorization'))).toEqual([
      'Bearer session-token',
      'Bearer device-token',
      null, // pairing is how a device gets its token
    ]);
  });

  it('sends no Authorization header when there is no token yet', async () => {
    const { api, sent } = setup([], { getToken: () => null });
    await api.call('getMe');
    expect(sent[0]?.headers.has('Authorization')).toBe(false);
  });

  it('says which version of the app is asking', async () => {
    const { api, sent } = setup([], { appVersion: '1.4.0' });
    await api.call('getMe');
    expect(sent[0]?.headers.get('X-Tamal-App-Version')).toBe('1.4.0');
    expect(sent[0]?.headers.get('Accept')).toBe('application/json');
  });

  it('sends a JSON body as the contract writes it', async () => {
    const { api, sent } = setup([json({}, 201)]);
    await api.call('createMenuItem', {
      body: { name: 'Taco', category_id: 'c1', price: centavos(2800) },
    });
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.headers.get('Content-Type')).toBe('application/json');
    expect(sent[0]?.body).toBe('{"name":"Taco","category_id":"c1","price":2800}');
  });

  it('sends a file as a form, and lets fetch write the Content-Type', async () => {
    const { api, sent } = setup([json({}, 201)]);
    const file = new Blob(['%PDF'], { type: 'application/pdf' });
    await api.call('importPurchasePhoto', {
      body: { file, location_id: 'loc1', supplier_id: null },
    });

    const form = sent[0]?.body;
    expect(form).toBeInstanceOf(FormData);
    if (!(form instanceof FormData)) return;
    expect([...form.keys()]).toEqual(['file', 'location_id']);
    expect(form.get('file')).toBeInstanceOf(Blob);
    expect(form.get('location_id')).toBe('loc1');
    expect(sent[0]?.headers.has('Content-Type')).toBe(false);
  });

  it('gives nothing back for 204 No Content', async () => {
    const { api, sent } = setup([new Response(null, { status: 204 })]);
    await expect(api.call('archiveMenuItem', { path: { id: 'i1' } })).resolves.toBeUndefined();
    expect(sent[0]?.method).toBe('DELETE');
  });
});

describe('Idempotency-Key', () => {
  it('goes with a create, new for each call unless the caller gives one', async () => {
    const { api, sent } = setup([json({}, 201), json({}, 201), json({}, 201)]);
    await api.call('createMenuCategory', { body: { name: 'Postres' } });
    await api.call('createMenuCategory', { body: { name: 'Postres' } });
    await api.call('createMenuCategory', { body: { name: 'Postres' }, idempotencyKey: 'form-7' });

    const keys = sent.map((request) => request.headers.get('Idempotency-Key'));
    expect(keys[0]).toMatch(UUID);
    expect(keys[1]).toMatch(UUID);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe('form-7');
  });

  it('stays out of the calls that do not take one', async () => {
    const { api, sent } = setup([]);
    await api.call('getMe');
    await api.call('updateMenuCategory', { path: { id: 'c1' }, body: { name: 'Postres' } });
    // Safe to repeat by design (contract section 5), so the contract gives it no key.
    await api.call('pushPosChanges', {
      body: { device_id: 'd1', location_id: 'loc1', sent_at: '2026-12-01T12:00:00Z' },
    });
    expect(sent.map((request) => request.headers.has('Idempotency-Key'))).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('makes keys that are UUIDs', () => {
    expect(newIdempotencyKey()).toMatch(UUID);
  });

  it('goes with the push when the caller names its batch', async () => {
    const { api, sent } = setup([]);
    await api.call('pushPosChanges', {
      body: { device_id: 'd1', location_id: 'loc1', sent_at: '2026-12-01T12:00:00Z' },
      headers: { 'Idempotency-Key': 'batch-1' },
    });
    expect(sent[0]?.headers.get('Idempotency-Key')).toBe('batch-1');
  });
});

describe('more headers for one call', () => {
  it('never replace the ones the client sets itself', async () => {
    const { api, sent } = setup([json({}, 201)], { getToken: () => 'token-1' });
    await api.call('createMenuCategory', {
      body: { name: 'Postres' },
      idempotencyKey: 'form-7',
      headers: {
        Authorization: 'Bearer other',
        Accept: 'text/html',
        'Idempotency-Key': 'mine',
        'X-Trace': 'abc',
      },
    });
    expect(sent[0]?.headers.get('Authorization')).toBe('Bearer token-1');
    expect(sent[0]?.headers.get('Accept')).toBe('application/json');
    expect(sent[0]?.headers.get('Idempotency-Key')).toBe('form-7');
    expect(sent[0]?.headers.get('X-Trace')).toBe('abc');
  });
});

describe('Retry-After', () => {
  const busy = (header: string | null, body: unknown = 'Service Unavailable') =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: 503,
      headers: header === null ? {} : { 'Retry-After': header },
    });

  it("is read as seconds, from an answer that is not the contract's", async () => {
    const { api } = setup([busy('30')]);
    const error = await failure(api.call('getMe'));
    expect(error).toMatchObject({ code: 'bad_response', status: 503, retryAfterMs: 30_000 });
  });

  it('is read as a date, from an error of the contract', async () => {
    const at = new Date(Date.now() + 90_000).toUTCString();
    const body = { error: { code: 'conflict', message: 'Busy.', message_es: 'Ocupado.' } };
    const { api } = setup([busy(at, body)]);
    const error = await failure(api.call('getMe'));
    expect(error.code).toBe('conflict');
    expect(error.retryAfterMs).toBeGreaterThan(80_000);
    expect(error.retryAfterMs).toBeLessThanOrEqual(90_000);
  });

  it('is null when the server did not say, and never negative or endless', async () => {
    const { api } = setup([
      busy(null),
      busy('soon'),
      busy('Wed, 21 Oct 2015 07:28:00 GMT'),
      busy('999999'),
    ]);
    expect((await failure(api.call('getMe'))).retryAfterMs).toBeNull();
    expect((await failure(api.call('getMe'))).retryAfterMs).toBeNull();
    expect((await failure(api.call('getMe'))).retryAfterMs).toBe(0);
    expect((await failure(api.call('getMe'))).retryAfterMs).toBe(60 * 60 * 1000);
  });
});

describe('errors', () => {
  it('turns the error body into an ApiError', async () => {
    const { api } = setup([
      json(
        {
          error: {
            code: 'version_conflict',
            message: 'The menu item changed since version 3.',
            message_es: 'Alguien más cambió este platillo. Vuelve a abrirlo.',
            details: [{ field: 'version', message: 'stale' }],
            request_id: 'req-42',
          },
        },
        409,
      ),
    ]);
    const error = await failure(
      api.call('updateMenuItem', { path: { id: 'i1' }, body: { version: 3 } }),
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      name: 'ApiError',
      operation: 'updateMenuItem',
      status: 409,
      code: 'version_conflict',
      message: 'The menu item changed since version 3.',
      messageEs: 'Alguien más cambió este platillo. Vuelve a abrirlo.',
      details: [{ field: 'version', message: 'stale' }],
      requestId: 'req-42',
      unreachable: false,
    });
  });

  it('fills what an error body may leave out', async () => {
    const { api } = setup([
      json(
        { error: { code: 'not_found', message: 'gone', message_es: 'No lo encontramos.' } },
        404,
      ),
    ]);
    const error = await failure(api.call('getMenuItem', { path: { id: 'i1' } }));
    expect(error).toMatchObject({ status: 404, code: 'not_found', details: [], requestId: null });
  });

  it('reports an answer that is not the contract’s', async () => {
    const { api } = setup([
      new Response('<html>Bad Gateway</html>', { status: 502 }),
      json({ detail: 'Not Found' }, 404),
      new Response('{"user":', { status: 200 }),
    ]);
    expect(await failure(api.call('getMe'))).toMatchObject({ code: 'bad_response', status: 502 });
    expect(await failure(api.call('getMe'))).toMatchObject({ code: 'bad_response', status: 404 });
    expect(await failure(api.call('getMe'))).toMatchObject({ code: 'bad_response', status: 200 });
  });

  it('reports a server that cannot be reached', async () => {
    const { api } = setup([
      () => {
        throw new TypeError('fetch failed');
      },
    ]);
    const error = await failure(api.call('getMe'));
    expect(error).toMatchObject({ code: 'network_error', status: 0, unreachable: true });
    expect(error.messageEs).toBe('No hay conexión con el servidor.');
    expect(error.cause).toBeInstanceOf(TypeError);
  });

  it('gives up after the timeout', async () => {
    const api = createApiClient({
      baseUrl: 'https://api.test',
      timeoutMs: 60_000,
      // Never answers: it ends only when the client cancels the request.
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
    });
    const error = await failure(api.call('getMe', { timeoutMs: 5 }));
    expect(error).toMatchObject({ code: 'timeout', status: 0, unreachable: true });
  });

  it('stops when the caller cancels', async () => {
    const controller = new AbortController();
    const { api, sent } = setup([
      (request) => {
        expect(request.url).toContain('/v1/me');
        controller.abort();
        throw new DOMException('The operation was aborted.', 'AbortError');
      },
    ]);
    const error = await failure(api.call('getMe', { signal: controller.signal }));
    expect(error).toMatchObject({ code: 'aborted', status: 0, unreachable: false });
    expect(sent).toHaveLength(1);
  });
});

describe('lists', () => {
  const page = (ids: string[], next: string | null) =>
    json({ items: ids.map((id) => ({ id })), next_cursor: next });

  it('follows next_cursor until the list ends', async () => {
    const { api, sent } = setup([page(['a', 'b'], '2'), page(['c', 'd'], '4'), page(['e'], null)]);
    const seen: number[] = [];
    for await (const one of api.pages('listMenuItems', { query: { limit: 2, q: 'taco' } })) {
      seen.push(one.items.length);
    }

    expect(seen).toEqual([2, 2, 1]);
    expect(sent.map((request) => new URL(request.url).search)).toEqual([
      '?limit=2&q=taco',
      '?limit=2&q=taco&cursor=2',
      '?limit=2&q=taco&cursor=4',
    ]);
  });

  it('gathers every item', async () => {
    const { api } = setup([page(['a', 'b'], 'x'), page(['c'], null)]);
    const items = await api.listAll('listMenuItems');
    expect(items.map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('starts from the cursor the caller gives', async () => {
    const { api, sent } = setup([page(['c'], null)]);
    await api.listAll('listOrders', { query: { cursor: '40' } });
    expect(sent.map((request) => new URL(request.url).search)).toEqual(['?cursor=40']);
  });

  it('stops asking when the caller stops reading', async () => {
    const { api, sent } = setup([page(['a'], '1'), page(['b'], '2')]);
    for await (const one of api.pages('listMenuItems')) {
      expect(one.items).toHaveLength(1);
      break;
    }
    expect(sent).toHaveLength(1);
  });

  it('refuses a list that never ends', async () => {
    const { api } = setup([page(['a'], '1'), page(['b'], '1')]);
    const error = await failure(api.listAll('listMenuItems'));
    expect(error).toMatchObject({ code: 'bad_response', operation: 'listMenuItems' });
  });
});
