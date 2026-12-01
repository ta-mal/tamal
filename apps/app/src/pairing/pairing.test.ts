import {
  type ApiClient,
  ApiError,
  type ApiErrorCode,
  type PairResponse,
  type PosSnapshot,
} from '@tamal/api-client';
import { describe, expect, it, vi } from 'vitest';
import { createConnectivity } from '../connectivity/connectivity';
import { openTestDb, type TestDb } from '../db/drivers/node.testing';
import { id, LOCATION, pullOf, snapshotOf, STAFF } from '../local/fixtures.testing';
import { createLocalStore, type LocalStore, q } from '../local/index';
import { createSyncEngine, type SyncEngine, type SyncState } from '../local/sync';
import {
  memoryPrefs,
  type MemoryPrefs,
  memorySecrets,
  type MemorySecrets,
} from '../pin/fixtures.testing';
import { createPairing, type DevicePairing, devicePlatformOf, PairingError } from './pairing';

const TOKEN = 'dev_tok_c3VwZXItc2VjcmV0by1kZS1wcnVlYmE';
const SERVER = 'https://api.example.test';
const OTHER_LOCATION = id(1, 2);

function apiError(code: ApiErrorCode, status: number): ApiError {
  return new ApiError({ operation: 'pairDevice', code, status, message: code, messageEs: code });
}
const unreachable = () => apiError('network_error', 0);

/** What the server answers to a pairing: the device the request named, at a location. */
function granted(deviceId: string, locationId: string = LOCATION.id, prefix = 'C'): PairResponse {
  return {
    device: {
      id: deviceId,
      name: 'Caja 1',
      location_id: locationId,
      platform: 'android',
      app_version: '0.1.0',
      folio_prefix: prefix,
      paired_at: '2026-12-01T10:00:00Z',
      paired_by: STAFF[2],
    },
    device_token: TOKEN,
  };
}

/** One device: its protected store, its preferences and its database outlive a "restart". */
interface Device {
  secrets: MemorySecrets;
  prefs: MemoryPrefs;
  db: TestDb;
  server: {
    url: string;
    /** What the server does with the next pairing, pull or snapshot. */
    pair: (body: { device_id: string; code: string }) => PairResponse | Promise<PairResponse>;
    pull: () => unknown;
    snapshot: () => PosSnapshot | Promise<PosSnapshot>;
    calls: string[];
  };
  /** The app, started on this device. Each call is a new process. */
  open(): { pairing: DevicePairing; local: LocalStore; api: Pick<ApiClient, 'call'> };
}

/** A database that keeps what is written to it, as every installed app has. */
const durable = (db: TestDb): TestDb => ({ ...db, persistent: true });

function device(db: TestDb = durable(openTestDb())): Device {
  const secrets = memorySecrets();
  const prefs = memoryPrefs();
  const server: Device['server'] = {
    url: SERVER,
    pair: (body) => granted(body.device_id),
    pull: () => pullOf('10'),
    snapshot: () => snapshotOf(),
    calls: [],
  };
  return {
    secrets,
    prefs,
    db,
    server,
    open() {
      const local = createLocalStore({ open: () => Promise.resolve(db) });
      const call = vi.fn((name: string, args: { body?: { device_id: string; code: string } }) => {
        server.calls.push(name);
        return Promise.resolve().then(() => {
          if (name === 'pairDevice' && args.body !== undefined) return server.pair(args.body);
          if (name === 'pullPosChanges') return server.pull();
          if (name === 'getPosSnapshot') return server.snapshot();
          throw new Error(`The test did not expect ${name}.`);
        });
      });
      const api = { call } as unknown as Pick<ApiClient, 'call'>;
      const pairing = createPairing({
        secrets,
        prefs,
        local,
        api: () => api,
        serverUrl: () => server.url,
        platform: 'android',
        appVersion: '0.1.0',
      });
      return { pairing, local, api };
    },
  };
}

/** A device that was paired and holds its snapshot: a point of sale. */
async function pairedDevice() {
  const one = device();
  const app = one.open();
  await app.pairing.start();
  await app.pairing.pair({ code: '482913', name: 'Caja 1' });
  await app.local.incoming.snapshot(snapshotOf());
  return { one, app };
}

/** A sync engine as the pairing store sees it: a state the test sets. */
function fakeSync() {
  let state = { problem: null } as SyncState;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refuse() {
      state = { ...state, problem: 'unauthenticated' };
      for (const listener of listeners) listener();
    },
  };
}

/** Everything the database holds, as one text: to look for what must never be in it. */
async function everythingIn(db: TestDb): Promise<string> {
  const tables = await db.query(`SELECT name FROM sqlite_master WHERE type = 'table'`);
  const rows = await Promise.all(
    tables.map((table) => db.query(`SELECT * FROM "${String(table.name)}"`)),
  );
  return JSON.stringify(rows);
}

describe('a new device', () => {
  it('is not paired, has no token and syncs for nobody', async () => {
    const { pairing } = device().open();
    expect(pairing.getState()).toEqual({ status: 'loading' });
    await pairing.start();
    expect(pairing.getState()).toEqual({ status: 'unpaired', lostData: false });
    expect(pairing.token()).toBeNull();
    expect(pairing.context()).toBeNull();
  });
});

describe('pairing with a manager code', () => {
  it('trades the code for the credential, keeps it, and syncs for the location from then on', async () => {
    const one = device();
    const { pairing, local, api } = one.open();
    await pairing.start();
    const paired = await pairing.pair({ code: '482913', name: '  Caja 1  ' });

    const identity = await local.device.identity();
    expect(api.call).toHaveBeenCalledWith('pairDevice', {
      body: {
        code: '482913',
        device_id: identity.deviceId,
        name: 'Caja 1',
        platform: 'android',
        app_version: '0.1.0',
      },
    });
    expect(paired).toMatchObject({ locationId: LOCATION.id, name: 'Caja 1', folioPrefix: 'C' });
    expect(pairing.getState()).toMatchObject({ status: 'paired', revoked: false });
    expect(pairing.token()).toBe(TOKEN);
    expect(pairing.context()).toEqual({ locationId: LOCATION.id });
    // The prefix the server gave starts this device's folios.
    expect(identity.deviceId).toBe(paired.deviceId);
    expect((await local.device.identity()).folioPrefix).toBe('C');
  });

  it('keeps the credential as ONE value in the protected store, and nowhere else', async () => {
    const { one } = await pairedDevice();
    expect([...one.secrets.values.keys()]).toEqual(['deviceCredential']);
    expect(one.secrets.values.get('deviceCredential')).toContain(TOKEN);
    // Not in the preferences, not in the SQLite documents.
    expect(one.prefs.dump()).not.toContain(TOKEN);
    expect(await everythingIn(one.db)).not.toContain(TOKEN);
  });

  it('never puts the code or the token in an error', async () => {
    const one = device();
    one.server.pair = () => Promise.reject(apiError('not_found', 404));
    const { pairing } = one.open();
    await pairing.start();
    const error = await pairing.pair({ code: '482913', name: 'Caja 1' }).catch((e: unknown) => e);
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain('482913');
  });

  it('is still paired after the app is closed and opened, with no network', async () => {
    const { one } = await pairedDevice();
    one.server.pair = () => Promise.reject(unreachable());
    one.server.pull = () => Promise.reject(unreachable());
    const { pairing } = one.open();
    await pairing.start();
    expect(pairing.getState()).toMatchObject({ status: 'paired', revoked: false });
    expect(pairing.token()).toBe(TOKEN);
    expect(pairing.context()).toEqual({ locationId: LOCATION.id });
  });

  it.each([
    ['a code the server does not know', apiError('not_found', 404), 'invalidCode'],
    [
      'a code that is not six digits for the server',
      apiError('validation_error', 422),
      'invalidCode',
    ],
    ['a code that was already used', apiError('conflict', 409), 'usedCode'],
    ['too many tries', apiError('rate_limited', 429), 'rateLimited'],
    ['an app that is too old', apiError('upgrade_required', 426), 'upgradeRequired'],
    ['no network', unreachable(), 'offline'],
    ['a server that takes too long', apiError('timeout', 0), 'offline'],
    ['a server that breaks', apiError('internal', 500), 'failed'],
  ] as const)('refuses %s, and the device stays as it was', async (_what, answer, reason) => {
    const one = device();
    one.server.pair = () => Promise.reject(answer);
    const { pairing, local } = one.open();
    await pairing.start();
    const error = await pairing.pair({ code: '482913', name: 'Caja 1' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PairingError);
    expect((error as PairingError).reason).toBe(reason);
    expect(pairing.getState()).toEqual({ status: 'unpaired', lostData: false });
    expect(one.secrets.values.size).toBe(0);
    expect((await local.device.identity()).folioPrefix).toBeNull();
  });

  it('does not ask the server for something that cannot be a code', async () => {
    const one = device();
    const { pairing } = one.open();
    await pairing.start();
    for (const input of [
      { code: '12345', name: 'Caja' },
      { code: 'abcdef', name: 'Caja' },
      { code: '482913', name: '   ' },
    ]) {
      await expect(pairing.pair(input)).rejects.toMatchObject({ reason: 'invalidCode' });
    }
    expect(one.server.calls).toEqual([]);
  });

  it('refuses an answer it could not use, before keeping anything', async () => {
    const one = device();
    one.server.pair = (body) => granted(body.device_id, LOCATION.id, 'caja-uno!');
    const { pairing } = one.open();
    await pairing.start();
    await expect(pairing.pair({ code: '482913', name: 'Caja 1' })).rejects.toMatchObject({
      reason: 'failed',
    });
    expect(one.secrets.values.size).toBe(0);
  });

  it('two taps on "Vincular" trade the code once', async () => {
    const one = device();
    const { pairing } = one.open();
    await pairing.start();
    const input = { code: '482913', name: 'Caja 1' };
    await Promise.all([pairing.pair(input), pairing.pair(input)]);
    expect(one.server.calls.filter((name) => name === 'pairDevice')).toHaveLength(1);
  });
});

describe('interrupted in the middle of pairing: never half paired', () => {
  it('the server accepted and the credential could not be saved: not paired, and it says why', async () => {
    const one = device();
    const { pairing } = one.open();
    await pairing.start();
    one.secrets.broken.writes = true;
    await expect(pairing.pair({ code: '482913', name: 'Caja 1' })).rejects.toMatchObject({
      reason: 'storage',
    });
    expect(pairing.getState()).toEqual({ status: 'unpaired', lostData: false });
    expect(pairing.token()).toBeNull();

    // After a restart: the same. A new code pairs it.
    one.secrets.broken.writes = false;
    const again = one.open();
    await again.pairing.start();
    expect(again.pairing.getState()).toEqual({ status: 'unpaired', lostData: false });
    await again.pairing.pair({ code: '111222', name: 'Caja 1' });
    expect(again.pairing.token()).toBe(TOKEN);
  });

  it('killed after the credential was saved and before the folio prefix: the next start finishes it', async () => {
    const one = device();
    const first = one.open();
    await first.pairing.start();
    // The app dies right after the protected store took the credential.
    const save = one.secrets.set.bind(one.secrets);
    one.secrets.set = async (key, value) => {
      await save(key, value);
      throw new Error('killed');
    };
    await first.pairing.pair({ code: '482913', name: 'Caja 1' }).catch(() => undefined);
    one.secrets.set = save;
    expect((await first.local.device.identity()).folioPrefix).toBeNull();

    const second = one.open();
    await second.pairing.start();
    expect(second.pairing.getState()).toMatchObject({ status: 'paired', revoked: false });
    expect((await second.local.device.identity()).folioPrefix).toBe('C');
  });

  it('killed before the first snapshot arrived: paired, and the download goes on by itself', async () => {
    const one = device();
    const first = one.open();
    await first.pairing.start();
    await first.pairing.pair({ code: '482913', name: 'Caja 1' });
    // The snapshot never arrives: no network, and then the app is closed.
    one.server.snapshot = () => Promise.reject(unreachable());
    const engineOf = (app: ReturnType<Device['open']>): SyncEngine =>
      createSyncEngine({
        api: app.api as ApiClient,
        local: app.local,
        connectivity: createConnectivity({ probe: () => Promise.resolve() }),
        context: app.pairing.context,
      });
    const firstSync = engineOf(first);
    await firstSync.syncNow();
    expect(firstSync.getState()).toMatchObject({ hasSnapshot: false, problem: 'unreachable' });

    // Opened again, with a network: nothing to type, the snapshot is taken.
    one.server.snapshot = () => snapshotOf();
    const second = one.open();
    await second.pairing.start();
    expect(second.pairing.getState()).toMatchObject({ status: 'paired' });
    const secondSync = engineOf(second);
    await secondSync.syncNow();
    expect(secondSync.getState()).toMatchObject({ hasSnapshot: true, problem: null });
    expect((await second.local.read(q.status())).location?.id).toBe(LOCATION.id);
    expect(one.server.calls.filter((name) => name === 'pairDevice')).toHaveLength(1);
  });
});

describe('a protected store that does not answer', () => {
  it('is not taken for "not paired", and reading again recovers', async () => {
    const { one } = await pairedDevice();
    one.secrets.broken.reads = true;
    const { pairing } = one.open();
    await pairing.start();
    expect(pairing.getState()).toEqual({ status: 'unavailable', what: 'credential' });
    expect(pairing.token()).toBeNull();
    expect(pairing.context()).toBeNull();
    // Nothing can be paired over a store that was not read: it might hold a credential.
    await expect(pairing.pair({ code: '482913', name: 'Caja 1' })).rejects.toMatchObject({
      reason: 'storage',
    });

    one.secrets.broken.reads = false;
    await pairing.start();
    expect(pairing.getState()).toMatchObject({ status: 'paired', revoked: false });
    expect(pairing.token()).toBe(TOKEN);
  });

  it('a value it does not understand is not a credential', async () => {
    const one = device();
    for (const junk of ['not json', '{"v":2,"token":"x"}', '{"v":1,"token":""}', 'null']) {
      one.secrets.values.set('deviceCredential', junk);
      const { pairing } = one.open();
      await pairing.start();
      expect(pairing.getState(), junk).toEqual({ status: 'unpaired', lostData: false });
      expect(pairing.token()).toBeNull();
    }
  });
});

describe('a database that keeps nothing (a browser tab whose storage another tab holds)', () => {
  it('is not a database to sell from: a paired device says so instead of opening empty', async () => {
    const { one } = await pairedDevice();
    // The same device, opened where the database is only in memory.
    const tab = device(openTestDb());
    tab.secrets.values.set('deviceCredential', one.secrets.values.get('deviceCredential') ?? '');
    const { pairing } = tab.open();
    await pairing.start();
    // Not "lost its data", not "not paired": nothing is decided.
    expect(pairing.getState()).toEqual({ status: 'unavailable', what: 'database' });
    expect(pairing.token()).toBeNull();
    expect(pairing.context()).toBeNull();
    expect(tab.secrets.values.get('deviceCredential')).toBe(
      one.secrets.values.get('deviceCredential'),
    );
  });

  it('is not paired at all: the code is not spent on a device that would forget it', async () => {
    const tab = device(openTestDb());
    const { pairing } = tab.open();
    await pairing.start();
    await expect(pairing.pair({ code: '482913', name: 'Caja 1' })).rejects.toMatchObject({
      reason: 'database',
    });
    expect(tab.server.calls).toEqual([]);
    expect(tab.secrets.values.size).toBe(0);
  });

  it('a database that cannot be opened at all is the same, for a paired device', async () => {
    const { one } = await pairedDevice();
    const broken = createLocalStore({ open: () => Promise.reject(new Error('disk')) });
    const pairing = createPairing({
      secrets: one.secrets,
      prefs: one.prefs,
      local: broken,
      api: () => ({ call: vi.fn() }),
      serverUrl: () => SERVER,
      platform: 'android',
      appVersion: '0.1.0',
    });
    await pairing.start();
    expect(pairing.getState()).toEqual({ status: 'unavailable', what: 'database' });
  });
});

describe('a credential that outlived its database (the app was reinstalled)', () => {
  it('asks to pair again instead of signing facts as a device the server never paired', async () => {
    const { one } = await pairedDevice();
    // The same Keychain, a new database: its device id is another.
    const reinstalled = device();
    reinstalled.secrets.values.set(
      'deviceCredential',
      one.secrets.values.get('deviceCredential') ?? '',
    );
    const { pairing, local } = reinstalled.open();
    await pairing.start();
    expect(pairing.getState()).toEqual({ status: 'unpaired', lostData: true });
    expect(pairing.token()).toBeNull();
    expect(pairing.context()).toBeNull();

    await pairing.pair({ code: '333444', name: 'Caja 1' });
    const stored = JSON.parse(reinstalled.secrets.values.get('deviceCredential') ?? '{}') as {
      deviceId: string;
    };
    expect(stored.deviceId).toBe((await local.device.identity()).deviceId);
  });
});

describe('a device the server no longer knows', () => {
  const refused = () => Promise.reject(apiError('unauthenticated', 401));

  it('is checked once more, then locked: no sync, and it remembers across restarts', async () => {
    const { one, app } = await pairedDevice();
    const sync = fakeSync();
    app.pairing.watch(sync);
    one.server.pull = refused;
    sync.refuse();
    await vi.waitFor(() => {
      expect(app.pairing.getState()).toMatchObject({ status: 'paired', revoked: true });
    });
    expect(one.server.calls.filter((name) => name === 'pullPosChanges')).toHaveLength(1);
    expect(app.pairing.context()).toBeNull();

    const again = one.open();
    await again.pairing.start();
    expect(again.pairing.getState()).toMatchObject({ status: 'paired', revoked: true });
    expect(again.pairing.context()).toBeNull();
  });

  it('one refusal that the second question does not confirm locks nothing', async () => {
    const { app } = await pairedDevice();
    const sync = fakeSync();
    app.pairing.watch(sync);
    sync.refuse(); // the server answers the check normally
    await expect(app.pairing.recheck()).resolves.toBe('paired');
    expect(app.pairing.getState()).toMatchObject({ revoked: false });
  });

  it('is not decided by a network that fails, or by an answer that is not the contract', async () => {
    const { one, app } = await pairedDevice();
    one.server.pull = () => Promise.reject(unreachable());
    await expect(app.pairing.recheck()).resolves.toBe('unreachable');
    one.server.pull = () => Promise.reject(apiError('bad_response', 401));
    await expect(app.pairing.recheck()).resolves.toBe('unknown');
    one.server.pull = () => Promise.reject(apiError('internal', 500));
    await expect(app.pairing.recheck()).resolves.toBe('unknown');
    expect(app.pairing.getState()).toMatchObject({ revoked: false });
  });

  it('deletes nothing: what was not sent is still on the device', async () => {
    const { one, app } = await pairedDevice();
    const order = await app.local.actingAs(STAFF[0]).openOrder({ channel: 'takeout' });
    one.server.pull = refused;
    await expect(app.pairing.recheck()).resolves.toBe('revoked');

    const again = one.open();
    await again.pairing.start();
    expect((await again.local.read(q.outbox())).count).toBe(1);
    expect(await again.local.read(q.order(order.id))).toMatchObject({ id: order.id });
    expect((await again.local.read(q.staff())).length).toBeGreaterThan(0);
  });

  it('comes back when the server says it knows the device again', async () => {
    const { one, app } = await pairedDevice();
    one.server.pull = refused;
    await app.pairing.recheck();
    expect(app.pairing.getState()).toMatchObject({ revoked: true });
    // Still refused: still locked.
    await expect(app.pairing.recheck()).resolves.toBe('revoked');

    one.server.pull = () => pullOf('10');
    await expect(app.pairing.recheck()).resolves.toBe('paired');
    expect(app.pairing.getState()).toMatchObject({ revoked: false });
    expect(app.pairing.context()).toEqual({ locationId: LOCATION.id });
  });

  it('is paired again with a new code, to the same location, and keeps its unsent work', async () => {
    const { one, app } = await pairedDevice();
    await app.local.actingAs(STAFF[0]).openOrder({ channel: 'takeout' });
    one.server.pull = refused;
    await app.pairing.recheck();

    one.server.pair = (body) => ({ ...granted(body.device_id), device_token: 'second-token' });
    await app.pairing.pair({ code: '555666', name: 'Caja 1' });
    expect(app.pairing.getState()).toMatchObject({ status: 'paired', revoked: false });
    expect(app.pairing.token()).toBe('second-token');
    expect((await app.local.read(q.outbox())).count).toBe(1);
  });

  it('refuses a code of another location while changes of the first one wait, and keeps nothing', async () => {
    const { one, app } = await pairedDevice();
    await app.local.actingAs(STAFF[0]).openOrder({ channel: 'takeout' });
    one.server.pull = refused;
    await app.pairing.recheck();
    const before = one.secrets.values.get('deviceCredential');

    one.server.pair = (body) => granted(body.device_id, OTHER_LOCATION);
    await expect(app.pairing.pair({ code: '777888', name: 'Caja 1' })).rejects.toMatchObject({
      reason: 'otherLocation',
    });
    expect(one.secrets.values.get('deviceCredential')).toBe(before);
    expect(app.pairing.getState()).toMatchObject({ status: 'paired', revoked: true });
    expect((await app.local.read(q.outbox())).count).toBe(1);
  });

  it('moves to another location when nothing waits to be sent', async () => {
    const { one, app } = await pairedDevice();
    one.server.pair = (body) => granted(body.device_id, OTHER_LOCATION, 'T2');
    await app.pairing.pair({ code: '777888', name: 'Terraza' });
    expect(app.pairing.context()).toEqual({ locationId: OTHER_LOCATION });
    expect((await app.local.device.identity()).folioPrefix).toBe('T2');
  });
});

describe('the token goes to the server that issued it, and nowhere else', () => {
  it('is not sent, and nothing syncs, when the app is pointed at another address', async () => {
    const { one, app } = await pairedDevice();
    one.server.url = 'https://someone-else.example.test';
    expect(app.pairing.token()).toBeNull();
    expect(app.pairing.context()).toBeNull();
    // Another server not knowing this device says nothing about its pairing.
    one.server.pull = () => Promise.reject(apiError('unauthenticated', 401));
    await expect(app.pairing.recheck()).resolves.toBe('unknown');
    expect(app.pairing.getState()).toMatchObject({ revoked: false });

    one.server.url = SERVER;
    expect(app.pairing.token()).toBe(TOKEN);
  });
});

describe('TEMPORARY: the demo location of a device that is not paired', () => {
  it('is adopted by a device with no credential, and remembered', async () => {
    const one = device();
    const { pairing, local } = one.open();
    await pairing.connect(LOCATION.id);
    expect(pairing.context()).toEqual({ locationId: LOCATION.id });
    expect(pairing.token()).toBeNull();
    expect((await local.device.identity()).folioPrefix).toMatch(/^D[0-9A-F]{2}$/);

    const again = one.open();
    await again.pairing.start();
    expect(again.pairing.context()).toEqual({ locationId: LOCATION.id });
  });

  it('ends when the device is paired for real', async () => {
    const one = device();
    const { pairing } = one.open();
    await pairing.connect(OTHER_LOCATION);
    await pairing.pair({ code: '482913', name: 'Caja 1' });
    expect(pairing.context()).toEqual({ locationId: LOCATION.id });
    expect(one.prefs.get('posLocation')).toBeNull();
  });

  it('is refused by a device that holds a credential, paired or un-paired', async () => {
    const { one, app } = await pairedDevice();
    await expect(app.pairing.connect(OTHER_LOCATION)).rejects.toThrow();
    one.server.pull = () => Promise.reject(apiError('unauthenticated', 401));
    await app.pairing.recheck();
    await expect(app.pairing.connect(OTHER_LOCATION)).rejects.toThrow();
    expect(app.pairing.context()).toBeNull();
  });
});

describe('the platform a device says it is', () => {
  it('is the shell, and for a desktop the system under it', () => {
    expect(devicePlatformOf('ios', 'anything')).toBe('ios');
    expect(devicePlatformOf('android', 'anything')).toBe('android');
    expect(devicePlatformOf('web', 'Mozilla/5.0 (Macintosh)')).toBe('web');
    expect(devicePlatformOf('desktop', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(
      'macos',
    );
    expect(devicePlatformOf('desktop', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(
      'windows',
    );
  });
});
