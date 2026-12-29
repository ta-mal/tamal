import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ApiClient,
  ApiError,
  createApiClient,
  isCentavos,
  isDecimalString,
  type Me,
  ROLE_PERMISSIONS,
  ROLES,
} from './index';

/**
 * The client against the real mock API (`apps/mock-api`), over HTTP: the two were generated
 * from the same contract, and this is where they meet.
 *
 * The test starts the mock itself, with uv, on a free port. To use one that already runs:
 *
 *   TAMAL_MOCK_API_URL=http://127.0.0.1:8600 pnpm --filter @tamal/api-client test
 *
 * Without uv the tests are skipped on a developer's machine. In CI that is an error, so CI
 * can never skip them quietly.
 */

const REPO_DIR = fileURLToPath(new URL('../../..', import.meta.url));
const RUNNING_MOCK = process.env.TAMAL_MOCK_API_URL;
const canStart = RUNNING_MOCK !== undefined || spawnSync('uv', ['--version']).status === 0;
if (!canStart && process.env.CI) {
  throw new Error('uv is not installed: the client cannot be tested against the mock API.');
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port);
        else reject(new Error('No free port.'));
      });
    });
  });
}

let mock: ChildProcess | undefined;
let baseUrl = RUNNING_MOCK ?? '';
let api: ApiClient;

async function startMock(): Promise<void> {
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  let log = '';
  mock = spawn(
    'uv',
    ['run', '--frozen', '--package', 'tamal-mock-api', 'uvicorn', 'tamal_mock_api.app:app'].concat([
      '--port',
      String(port),
      '--log-level',
      'warning',
    ]),
    // Its own process group, so stopping it also stops the Python that uv started.
    {
      cwd: REPO_DIR,
      env: { ...process.env, TAMAL_ENV: 'development', TAMAL_MOCK_DEMO_CLOCK: 'fixed' },
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: true,
    },
  );
  mock.stderr?.on('data', (chunk: Buffer) => {
    log += chunk.toString();
  });

  for (let attempt = 0; attempt < 600; attempt++) {
    if (mock.exitCode !== null) throw new Error(`The mock API did not start:\n${log}`);
    const up = await fetch(`${baseUrl}/healthz`).then(
      (response) => response.ok,
      () => false,
    );
    if (up) return;
    await sleep(100);
  }
  throw new Error(`The mock API did not answer in a minute:\n${log}`);
}

function stopMock(): void {
  if (mock?.pid === undefined || mock.exitCode !== null) return;
  if (process.platform === 'win32') mock.kill();
  else process.kill(-mock.pid, 'SIGTERM');
}

describe.skipIf(!canStart)('against the mock API', () => {
  beforeAll(async () => {
    if (RUNNING_MOCK === undefined) await startMock();
    api = createApiClient({
      baseUrl,
      appVersion: '0.1.0',
      getToken: (scheme) => (scheme === 'userAuth' ? 'mock-owner' : 'mock-device-token'),
    });
  }, 120_000);

  afterAll(stopMock);

  it('answers getMe with the typed shape', async () => {
    const me: Me = await api.call('getMe');
    expect(me.role).toBe('owner');
    expect(me.user.name).toEqual(expect.any(String));
    expect(me.locations.length).toBeGreaterThan(0);
    expect(me.permissions).toContain('finance.read');
  });

  it('gives each role the permissions of the generated table', async () => {
    for (const role of ROLES) {
      const asRole = createApiClient({ baseUrl, getToken: () => `mock-${role}` });
      const me = await asRole.call('getMe');
      expect(me.role).toBe(role);
      expect([...me.permissions].sort()).toEqual([...ROLE_PERMISSIONS[role]].sort());
    }
  });

  it('downloads a snapshot whose money and decimals are what the types say', async () => {
    const me = await api.call('getMe');
    const location = me.locations[0];
    if (!location) throw new Error('The demo restaurant has no location.');
    const snapshot = await api.call('getPosSnapshot', { query: { location_id: location.id } });

    expect(snapshot.location.id).toBe(location.id);
    expect(snapshot.cursor).toEqual(expect.any(String));
    expect(snapshot.menu_items.length).toBeGreaterThan(0);
    for (const item of snapshot.menu_items) {
      expect(isCentavos(item.price)).toBe(true);
      expect(isDecimalString(item.tax_rate)).toBe(true);
    }
    for (const order of snapshot.open_orders) {
      expect(isCentavos(order.totals.total)).toBe(true);
      for (const line of order.lines ?? []) expect(isDecimalString(line.qty)).toBe(true);
    }
  });

  it('pages through a list to the same items as one big page', async () => {
    const onePage = await api.call('listMenuItems', { query: { limit: 200 } });
    expect(onePage.next_cursor ?? null).toBeNull();
    expect(onePage.items.length).toBeGreaterThan(2);

    let pages = 0;
    for await (const page of api.pages('listMenuItems', { query: { limit: 2 } })) {
      expect(page.items.length).toBeLessThanOrEqual(2);
      pages += 1;
    }
    expect(pages).toBe(Math.ceil(onePage.items.length / 2));

    const all = await api.listAll('listMenuItems', { query: { limit: 2 } });
    expect(all.map((item) => item.id)).toEqual(onePage.items.map((item) => item.id));
  });

  it('creates with an Idempotency-Key and reads the answer', async () => {
    const created = await api.call('createMenuCategory', {
      body: { name: 'Postres' },
      idempotencyKey: 'tm-123-test',
    });
    expect(created).toMatchObject({ name: 'Postres', version: 1 });
    expect(created.id).toEqual(expect.any(String));
  });

  it('archives with no answer body', async () => {
    // An empty one: like the real API, the mock refuses to archive a category with dishes (TM-1934).
    const category = await api.call('createMenuCategory', { body: { name: 'Para archivar' } });
    await expect(
      api.call('archiveMenuCategory', { path: { id: category.id } }),
    ).resolves.toBeUndefined();
  });

  it('uploads a file as a form', async () => {
    const file = new Blob(['not really a photo'], { type: 'image/jpeg' });
    const stored = await api.call('uploadFile', { body: { file, purpose: 'expense_receipt' } });
    expect(stored).toMatchObject({ purpose: 'expense_receipt', mime: 'image/jpeg' });
  });

  it('turns "not found" into an ApiError', async () => {
    const call = api.call('getMenuItem', {
      path: { id: '00000000-0000-7000-8000-000000000000' },
    });
    await expect(call).rejects.toBeInstanceOf(ApiError);
    await expect(call).rejects.toMatchObject({
      operation: 'getMenuItem',
      status: 404,
      code: 'not_found',
      messageEs: expect.any(String) as string,
    });
  });

  it('turns a refused body into an ApiError that names the fields', async () => {
    // An empty name passes the types (it is a string) and fails the contract (min length 1).
    const call = api.call('createMenuCategory', { body: { name: '' } });
    await expect(call).rejects.toMatchObject({
      status: 422,
      code: 'validation_error',
      details: [{ field: 'name' }],
    });
  });

  it('says so when nothing listens at the address', async () => {
    const nowhere = createApiClient({ baseUrl: `http://127.0.0.1:${await freePort()}` });
    await expect(nowhere.call('getMe')).rejects.toMatchObject({
      code: 'network_error',
      status: 0,
      unreachable: true,
    });
  });
});
