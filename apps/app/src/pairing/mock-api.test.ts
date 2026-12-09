import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createApiClient } from '@tamal/api-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectivity, observeApi } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { createLocalStore, q } from '../local/index';
import { createSyncEngine, syncStatus } from '../local/sync';
import { memoryPrefs, memorySecrets, typed } from '../pin/fixtures.testing';
import { createPinAuth } from '../pin/pinAuth';
import { createAppAuth } from '../session/appAuth';
import { createDemoAuth } from '../session/demoAuth';
import { createUnprotectedSecretStore } from '../platform/storage';
import { createPairing } from './pairing';

/**
 * Pairing and PIN login against the real mock API (`apps/mock-api`), over HTTP, with the
 * app's own parts put together as `app/services.ts` does: a manager makes a code, the device
 * trades it, takes its snapshot with the token it got, and the demo people get in with the
 * demo PINs, whose verifiers the mock makes with Python's `hashlib`.
 *
 * Like `local/mock-api.test.ts`: the test starts the mock with uv on a free port
 * (`TAMAL_MOCK_API_URL` uses one that already runs), is skipped without uv on a developer's
 * machine, and fails without it in CI.
 */

const REPO_DIR = fileURLToPath(new URL('../../../..', import.meta.url));
const RUNNING_MOCK = process.env.TAMAL_MOCK_API_URL;
const canStart = RUNNING_MOCK !== undefined || spawnSync('uv', ['--version']).status === 0;
if (!canStart && process.env.CI) {
  throw new Error('uv is not installed: pairing cannot be tested against the mock API.');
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
    { cwd: REPO_DIR, stdio: ['ignore', 'ignore', 'pipe'], detached: true },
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

/** The app on one device, wired as `app/services.ts` wires it, with the calls it made. */
function app() {
  const secrets = memorySecrets();
  const prefs = memoryPrefs();
  // A database that keeps what is written, as an installed app has.
  const db = { ...openTestDb(), persistent: true };
  const sent: { url: string; authorization: string | null }[] = [];
  const connectivity = createConnectivity({ probe: () => Promise.resolve() });
  const local = createLocalStore({ open: () => Promise.resolve(db) });
  const pairing = createPairing({
    secrets,
    prefs,
    local,
    api: () => api,
    serverUrl: () => baseUrl,
    platform: 'android',
    appVersion: '0.1.0',
  });
  const auth = createAppAuth({
    demo: createDemoAuth({
      secrets: createUnprotectedSecretStore(prefs),
      prefs,
      fetchMe: () => api.call('getMe'),
    }),
    pin: createPinAuth({ local, pairing, prefs }),
    pairing,
  });
  const api = observeApi(
    createApiClient({
      baseUrl: () => baseUrl,
      getToken: auth.getToken,
      appVersion: '0.1.0',
      timeoutMs: 5000,
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        const url = input instanceof Request ? input.url : input.toString();
        sent.push({ url, authorization: headers.get('authorization') });
        return fetch(input, init);
      },
    }),
    connectivity.reportApi,
  );
  const sync = createSyncEngine({
    api,
    local,
    connectivity,
    context: pairing.context,
    onContextChange: pairing.subscribe,
  });
  return { secrets, prefs, db, sent, local, pairing, auth, api, sync };
}

describe.skipIf(!canStart)('against the mock API', () => {
  beforeAll(async () => {
    if (RUNNING_MOCK === undefined) await startMock();
  }, 120_000);

  afterAll(() => {
    if (mock?.pid !== undefined) {
      try {
        process.kill(-mock.pid);
      } catch {
        mock.kill();
      }
    }
  });

  it('a manager makes a code, the device trades it, downloads and is ready to sell', async () => {
    // The manager, with their account, in the back office.
    const office = createApiClient({ baseUrl, getToken: () => 'mock-manager' });
    const me = await office.call('getMe');
    const location = me.locations[0];
    if (location === undefined) throw new Error('The demo manager has no location.');
    const code = await office.call('createPairingCode', { body: { location_id: location.id } });
    expect(code.code).toMatch(/^[0-9]{6}$/);
    expect(Date.parse(code.expires_at)).toBeGreaterThan(Date.now());

    // The new device.
    const device = app();
    await device.pairing.start();
    expect(device.pairing.getState()).toEqual({ status: 'unpaired', lostData: false });
    const paired = await device.pairing.pair({ code: code.code, name: 'Tablet de prueba' });
    expect(paired).toMatchObject({ locationId: location.id, name: 'Tablet de prueba' });

    // Trading the code carries no token: the code is the credential.
    const trade = device.sent.find(({ url }) => url.endsWith('/v1/devices/pair'));
    expect(trade?.authorization).toBeNull();

    await device.sync.syncNow();
    expect(syncStatus(device.sync.getState())).toBe('upToDate');
    expect((await device.local.read(q.status())).location?.id).toBe(location.id);
    expect((await device.local.read(q.menu())).items.length).toBeGreaterThan(0);

    // Every call of the POS carries the token the pairing gave, and nothing else does.
    const stored = JSON.parse(device.secrets.values.get('deviceCredential') ?? '{}') as {
      token?: string;
    };
    expect(stored.token).toBeTruthy();
    const posCalls = device.sent.filter(({ url }) => url.includes('/v1/pos/'));
    expect(posCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of posCalls) expect(call.authorization).toBe(`Bearer ${stored.token}`);
    // The folio prefix is the one the server gave.
    expect((await device.local.device.identity()).folioPrefix).toBe(paired.folioPrefix);
  });

  it('the demo people get in with their PINs, checked on the device against the server verifiers', async () => {
    const device = app();
    await device.pairing.start();
    await device.pairing.pair({ code: '482913', name: 'Caja de prueba' });
    await device.sync.syncNow();
    const staff = await device.local.read(q.staff());
    const person = (name: string) => {
      const found = staff.find(({ display_name }) => display_name === name);
      if (found === undefined) throw new Error(`The demo has no ${name}.`);
      return found;
    };

    // No call to the server from here on: the PIN is checked with what the device holds.
    const before = device.sent.length;
    const waiter = await device.auth.pin.signIn(person('Ana').id, typed('3333'));
    expect(waiter).toMatchObject({ ok: true, user: { name: 'Ana', role: 'waiter', via: 'pin' } });
    expect(await device.auth.pin.signIn(person('Ana').id, typed('3334'))).toMatchObject({
      ok: false,
      reason: 'wrong',
      attemptsLeft: 4,
    });
    const manager = await device.auth.pin.signIn(person('Marisol').id, typed('1111'));
    expect(manager).toMatchObject({ ok: true, user: { role: 'manager' } });
    // One person's PIN does not open another person's name.
    expect(await device.auth.pin.signIn(person('Beto').id, typed('1111'))).toMatchObject({
      ok: false,
    });
    expect(device.sent.length).toBe(before);

    // The role decides what the person sees: the contract's own permissions.
    if (waiter.ok && manager.ok) {
      expect(waiter.user.permissions).toContain('pos.sell');
      expect(waiter.user.permissions).not.toContain('pos.void');
      expect(manager.user.permissions).toContain('pos.void');
      expect(manager.user.permissions).toContain('devices.manage');
    }
    // A PIN session calls the POS with the device token and has no account token.
    expect(await device.auth.getToken('userAuth')).toBeNull();
    expect(await device.auth.getToken('deviceAuth')).toBeTruthy();
  });

  it('nothing secret is left in the preferences or in the database', async () => {
    const device = app();
    await device.pairing.start();
    await device.pairing.pair({ code: '482913', name: 'Caja de prueba' });
    await device.sync.syncNow();
    const staff = await device.local.read(q.staff());
    const ana = staff.find(({ display_name }) => display_name === 'Ana');
    await device.auth.pin.signIn(ana?.id ?? '', typed('3333'));

    const token = (
      JSON.parse(device.secrets.values.get('deviceCredential') ?? '{}') as {
        token: string;
      }
    ).token;
    const tables = await device.db.query(`SELECT name FROM sqlite_master WHERE type = 'table'`);
    const rows = await Promise.all(
      tables.map((table) => device.db.query(`SELECT * FROM "${String(table.name)}"`)),
    );
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(device.prefs.dump()).not.toContain(token);
    // The verifier is in the database (that is how a PIN works offline) and nowhere else.
    expect(device.prefs.dump()).not.toContain(ana?.pin?.hash_b64);
  });
});
