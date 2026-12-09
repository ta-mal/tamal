import { createApiClient } from '@tamal/api-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createConnectivity, observeApi } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { createLocalStore, q } from '../local/index';
import { canStartMockApi, type MockApi, startMockApi } from '../local/mockApi.testing';
import { createPusher } from '../local/push';
import { createSyncEngine } from '../local/sync';
import { memoryPrefs, memorySecrets, typed } from '../pin/fixtures.testing';
import { createPinAuth } from '../pin/pinAuth';
import { createUnprotectedSecretStore } from '../platform/storage';
import { createAppAuth } from '../session/appAuth';
import { createDemoAuth } from '../session/demoAuth';
import { createPairing } from './pairing';

/**
 * The pairing (#141) and the outbox (#143) on one device, put together as `app/services.ts`
 * does, against the real mock API: what each of the two asks of the other.
 *
 * - The device sends what was sold on it whoever is at the screen, also with nobody signed in
 *   (a locked device), with the token and the identity the pairing gave it.
 * - A device the server no longer knows (a manager un-paired it) keeps everything: its outbox
 *   is not cleared, the device locks, and the same outbox goes out once it is paired again.
 * - A cursor the server never gave out leads to a new snapshot. The device stays paired and
 *   what waits is still there.
 *
 * The mock un-pairs nothing (`08-pairing-and-login.md`, gap 12), so the test answers `401` in
 * the server's place, with the contract's own error body.
 */

const REFUSED = {
  error: {
    code: 'unauthenticated',
    message: 'This device is not paired.',
    message_es: 'Este dispositivo no está vinculado.',
    details: [],
  },
};
const DOWN = {
  error: {
    code: 'internal',
    message: 'The server cannot take this now.',
    message_es: 'El servidor no puede recibir esto ahora.',
    details: [],
  },
};

interface Sent {
  url: string;
  authorization: string | null;
  body: unknown;
}

const answer = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

let mock: MockApi | undefined;

/** The app on one device, wired as `app/services.ts` wires it, with a server it can bend. */
function app(baseUrl: string) {
  const secrets = memorySecrets();
  const prefs = memoryPrefs();
  // A database that keeps what is written, as an installed app has.
  const db = { ...openTestDb(), persistent: true };
  const sent: Sent[] = [];
  /** What the server does that the mock cannot be asked to do. */
  const server = { refusesDevice: false, pushIsDown: false, forgotCursors: false };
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
        let url = input instanceof Request ? input.url : input.toString();
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        sent.push({ url, authorization: headers.get('authorization'), body });
        if (url.includes('/v1/pos/')) {
          if (server.refusesDevice) return Promise.resolve(answer(401, REFUSED));
          if (server.pushIsDown && url.includes('/sync/push')) {
            return Promise.resolve(answer(503, DOWN));
          }
          if (server.forgotCursors && url.includes('/sync/pull')) {
            // Once: the device asks from a place this server never gave out.
            server.forgotCursors = false;
            const asked = new URL(url);
            asked.searchParams.set('cursor', '999999999');
            url = asked.toString();
            return fetch(url, init);
          }
        }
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
  // The loop's own rule "a wake-up right after a try is ignored" is not what is tested here.
  const pusher = createPusher({ api, local, auth, timings: { wakeGapMs: 0 } });
  sync.setPusher(pusher);
  pairing.watch(sync);

  const device = () => {
    const state = pairing.getState();
    if (state.status !== 'paired') throw new Error('The device is not paired.');
    return state.device;
  };
  const token = (): string =>
    (JSON.parse(secrets.values.get('deviceCredential') ?? '{}') as { token: string }).token;
  const pushes = () => sent.filter(({ url }) => url.includes('/v1/pos/sync/push'));
  const waiting = async (): Promise<number> => (await local.read(q.outbox())).count;

  /** Pairs the device and takes its first snapshot. */
  async function pair(code: string): Promise<void> {
    await pairing.start();
    await pairing.pair({ code, name: 'Caja de prueba' });
    await sync.syncNow();
  }

  /** Ana enters with her PIN and sells one dish at the counter. */
  async function anaSells() {
    const ana = (await local.read(q.staff())).find(({ display_name }) => display_name === 'Ana');
    if (ana === undefined) throw new Error('The demo has no Ana.');
    const entered = await auth.pin.signIn(ana.id, typed('3333'));
    if (!entered.ok) throw new Error('Ana could not get in with her PIN.');
    // A dish that asks nothing more: no options to choose.
    const dish = (await local.read(q.menu())).items.find(
      (item) => (item.modifier_group_ids ?? []).length === 0,
    );
    if (dish === undefined) throw new Error('The demo has no dish without options.');
    const pos = local.actingAs(ana.id);
    const opened = await pos.openOrder({ channel: 'counter' });
    return { ana, order: await pos.addLine(opened.id, { menuItemId: dish.id }) };
  }

  return {
    server,
    sent,
    local,
    pairing,
    auth,
    sync,
    pusher,
    device,
    token,
    pushes,
    waiting,
    pair,
    anaSells,
  };
}

describe.skipIf(!canStartMockApi)('pairing and the outbox, against the mock API', () => {
  beforeAll(async () => {
    mock = await startMockApi();
  }, 120_000);

  afterAll(() => {
    mock?.stop();
  });

  const url = (): string => {
    if (mock === undefined) throw new Error('The mock API is not running.');
    return mock.url;
  };

  it('a locked device sends what was sold on it, as the device the server paired', async () => {
    const tablet = app(url());
    await tablet.pair('482913');
    const { order } = await tablet.anaSells();
    // The device locks: nobody is signed in, and there is no account token.
    await tablet.auth.signOut();
    expect(await tablet.auth.getToken('userAuth')).toBeNull();
    expect(await tablet.auth.getToken('deviceAuth')).toBe(tablet.token());
    expect(tablet.pairing.context()).toEqual({ locationId: tablet.device().locationId });
    expect(await tablet.waiting()).toBe(1);

    await tablet.sync.syncNow();

    expect(await tablet.waiting()).toBe(0);
    expect(tablet.pusher.getState().problem).toBeNull();
    const push = tablet.pushes().at(-1);
    expect(push?.authorization).toBe(`Bearer ${tablet.token()}`);
    // The push says who sends it with what the pairing holds, and the folio is the device's.
    expect(push?.body).toMatchObject({
      device_id: tablet.device().deviceId,
      location_id: tablet.device().locationId,
      orders: [{ id: order.id }],
    });
    expect(order.folio.startsWith(tablet.device().folioPrefix)).toBe(true);
  });

  it('a device the server no longer knows keeps its outbox, locks, and sends it once paired again', async () => {
    const tablet = app(url());
    await tablet.pair('482913');
    // Ana sells, and a manager un-pairs the device before the order has left it.
    const { ana, order } = await tablet.anaSells();
    tablet.server.refusesDevice = true;
    await tablet.sync.syncNow();
    // From here on the engine runs by itself, as in the app: it hears the pairing change.
    const stop = tablet.sync.start();
    try {
      // The pairing asked once more and took the server's word: the device is locked.
      await vi.waitFor(() => {
        expect(tablet.pairing.getState()).toMatchObject({ status: 'paired', revoked: true });
      });
      expect(tablet.pairing.context()).toBeNull();
      expect(tablet.pusher.getState().problem).toBe('unauthenticated');
      expect(await tablet.auth.pin.signIn(ana.id, typed('3333'))).toMatchObject({ ok: false });
      // Nothing on it was deleted: the order is there, and it still waits to be sent.
      expect(await tablet.waiting()).toBe(1);
      expect(await tablet.local.read(q.order(order.id))).toMatchObject({
        id: order.id,
        lines: [{ id: order.lines?.[0]?.id }],
      });
      // An un-paired device asks the server nothing more for its location.
      const asked = tablet.sent.length;
      await tablet.sync.syncNow();
      expect(tablet.sent.length).toBe(asked);
      expect(await tablet.waiting()).toBe(1);

      // Paired again, to the same location: the same outbox goes out, with the token of
      // the new pairing (the mock gives every device the same one).
      tablet.server.refusesDevice = false;
      await tablet.pairing.pair({ code: '482914', name: 'Caja de prueba' });
      expect(tablet.pairing.getState()).toMatchObject({ status: 'paired', revoked: false });
      await vi.waitFor(async () => {
        expect(await tablet.waiting()).toBe(0);
      });
      const push = tablet.pushes().at(-1);
      expect(push?.body).toMatchObject({
        device_id: tablet.device().deviceId,
        orders: [{ id: order.id }],
      });
      expect(push?.authorization).toBe(`Bearer ${tablet.token()}`);
      expect(tablet.pusher.getState().problem).toBeNull();
    } finally {
      stop();
    }
  });

  it('a cursor the server never gave out: a new snapshot, still paired, and what waits is not lost', async () => {
    const tablet = app(url());
    await tablet.pair('482913');
    // The order cannot be sent yet, so it is in the outbox when the snapshot arrives.
    tablet.server.pushIsDown = true;
    const { order } = await tablet.anaSells();
    const snapshots = () => tablet.sent.filter(({ url }) => url.includes('/v1/pos/snapshot'));
    expect(snapshots()).toHaveLength(1);

    tablet.server.forgotCursors = true;
    await tablet.sync.syncNow();

    expect(snapshots()).toHaveLength(2);
    expect(tablet.pairing.getState()).toMatchObject({ status: 'paired', revoked: false });
    expect(await tablet.waiting()).toBe(1);
    expect(await tablet.local.read(q.order(order.id))).toMatchObject({
      id: order.id,
      lines: [{ id: order.lines?.[0]?.id }],
    });

    // The server takes pushes again: the order goes, from the cursor of the new snapshot.
    tablet.server.pushIsDown = false;
    tablet.pusher.wake('person');
    await tablet.sync.syncNow();
    expect(await tablet.waiting()).toBe(0);
    expect(tablet.sync.getState().problem).toBeNull();
  });
});
