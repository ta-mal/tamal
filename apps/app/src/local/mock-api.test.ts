import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { type ApiClient, centavos, createApiClient, type PushResponse } from '@tamal/api-client';
import { totalsMatch } from '@tamal/money';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createConnectivity, observeApi } from '../connectivity/connectivity';
import { openTestDb, type TestDb } from '../db/drivers/node.testing';
import { theOrder } from './fixtures.testing';
import { createLocalStore, type LocalStore, q } from './index';
import { createSyncEngine, type SyncEngine, syncStatus } from './sync';

/**
 * The local database against the real mock API (`apps/mock-api`), over HTTP: snapshot, pull,
 * another device's change arriving, a push and its way back, and being interrupted. The mock
 * merges with the real engine (`packages/pos-core`), so what is checked here is what the
 * backend will do.
 *
 * The test starts the mock itself, with uv, on a free port. To use one that already runs:
 *
 *   TAMAL_MOCK_API_URL=http://127.0.0.1:8600 pnpm --filter @tamal/app test
 *
 * Without uv the tests are skipped on a developer's machine. In CI that is an error, so CI
 * can never skip them quietly.
 */

const REPO_DIR = fileURLToPath(new URL('../../../..', import.meta.url));
const RUNNING_MOCK = process.env.TAMAL_MOCK_API_URL;
const canStart = RUNNING_MOCK !== undefined || spawnSync('uv', ['--version']).status === 0;
if (!canStart && process.env.CI) {
  throw new Error('uv is not installed: the local database cannot be tested against the mock API.');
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
let locationId = '';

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

/** One pretend device: its own database, its own engine, the same server. */
interface Device {
  db: TestDb;
  local: LocalStore;
  sync: SyncEngine;
  api: ApiClient;
  /** Sends what waits, as the loop of #143 will: one push, then what the server answered. */
  push(): Promise<PushResponse>;
}

function device(db: TestDb = openTestDb(), url: () => string = () => baseUrl): Device {
  const connectivity = createConnectivity({ probe: () => Promise.resolve() });
  const api = observeApi(
    createApiClient({ baseUrl: url, appVersion: '0.1.0', timeoutMs: 5000 }),
    connectivity.reportApi,
  );
  const local = createLocalStore({ open: () => Promise.resolve(db) });
  const sync = createSyncEngine({ api, local, connectivity, context: () => ({ locationId }) });
  return {
    db,
    local,
    sync,
    api,
    async push() {
      const batch = await local.outbox.next();
      const identity = await local.device.identity();
      const answer = await api.call('pushPosChanges', {
        body: {
          device_id: identity.deviceId,
          location_id: locationId,
          sent_at: new Date().toISOString(),
          ...batch.request,
        },
      });
      await local.outbox.settle(batch.sent, answer.results);
      return answer;
    },
  };
}

/** A device that took its snapshot and can sell. */
async function paired(prefix: string): Promise<Device> {
  const one = device();
  await one.sync.syncNow();
  await one.local.device.pair(prefix);
  return one;
}

describe.skipIf(!canStart)('against the mock API', () => {
  let waiter = '';
  let agua = '';

  beforeAll(async () => {
    if (RUNNING_MOCK === undefined) await startMock();
    const api = createApiClient({ baseUrl });
    locationId = (await api.call('getMe')).locations[0]?.id ?? '';
    const snapshot = await api.call('getPosSnapshot', { query: { location_id: locationId } });
    waiter = snapshot.staff.find((person) => person.role === 'waiter')?.id ?? '';
    // A dish with no required modifier.
    const groups = new Map(snapshot.modifier_groups.map((group) => [group.id, group]));
    agua =
      snapshot.menu_items.find(
        (item) =>
          item.is_available !== false &&
          (item.modifier_group_ids ?? []).every((id) => (groups.get(id)?.min_select ?? 0) === 0),
      )?.id ?? '';
    expect(waiter && agua).not.toBe('');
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

  it('first run: the menu, the floor, the staff and the open orders are on the device', async () => {
    const { local, sync, api } = device();
    await sync.syncNow();
    expect(syncStatus(sync.getState())).toBe('upToDate');

    const served = await api.call('getPosSnapshot', { query: { location_id: locationId } });
    const menu = await local.read(q.menu({ includeInactive: true }));
    expect(menu.items).toHaveLength(served.menu_items.length);
    expect(menu.items.find((item) => item.id === agua)).toEqual(
      served.menu_items.find((item) => item.id === agua),
    );
    expect(menu.modifierGroups).toHaveLength(served.modifier_groups.length);
    const staff = await local.read(q.staff());
    expect(staff.some((person) => person.pin?.algo === 'pbkdf2-sha256+device-key')).toBe(true);
    const floor = await local.read(q.floor());
    expect(floor.areas.flatMap((area) => area.tables)).toHaveLength(served.tables.length);
    expect((await local.read(q.location()))?.timezone).toBe('America/Mexico_City');
    expect((await local.read(q.settings()))?.void_reasons.length).toBeGreaterThan(0);
    // The demo's open order sits on its table, to the centavo the server computed.
    const seated = floor.areas.flatMap((area) => area.tables).flatMap((table) => table.orders);
    const demo = served.open_orders.find((order) => order.folio === 'B-0017');
    expect(seated.find((order) => order.folio === 'B-0017')).toEqual(demo);
    expect(await local.read(q.openShifts())).toHaveLength(served.open_shifts.length);
    expect((await local.check()).problems).toEqual([]);
  });

  it('after a restart with no network, everything is still there', async () => {
    const first = device();
    await first.sync.syncNow();
    const menu = await first.local.read(q.menu());

    // The app is closed and opened again, and the server is gone (nothing listens there).
    const dead = `http://127.0.0.1:${await freePort()}`;
    const again = device(first.db, () => dead);
    await again.sync.syncNow();
    expect(again.sync.getState()).toMatchObject({ problem: 'unreachable', hasSnapshot: true });
    expect(syncStatus(again.sync.getState())).toBe('offline');
    expect(await again.local.read(q.menu())).toEqual(menu);
    // And it sells: an order opened and saved with no network at all.
    await again.local.device.pair('Z');
    const pos = again.local.actingAs(waiter);
    const order = await pos.openOrder({ channel: 'takeout' });
    const withLine = await pos.addLine(order.id, { menuItemId: agua });
    expect(withLine.totals.total).toBeGreaterThan(0);
    expect((await again.local.read(q.outbox())).count).toBe(1);
  });

  it('a price changed on the server shows up after the next pull', async () => {
    const { local, sync, api } = await paired('P');
    const before = (await local.read(q.menu())).items.find((item) => item.id === agua);
    if (!before) throw new Error('the dish is on the menu');
    const told: string[] = [];
    local.subscribe((changed) => told.push(...changed));

    const newPrice = centavos(before.price + 250);
    await api.call('updateMenuItem', { path: { id: agua }, body: { price: newPrice } });
    try {
      await sync.syncNow();
      const after = (await local.read(q.menu())).items.find((item) => item.id === agua);
      expect(after?.price).toBe(newPrice);
      expect(after?.version).toBe(before.version + 1);
      expect(told).toContain('catalog:menu_items');
      // A line sold from now on carries the new price.
      const pos = local.actingAs(waiter);
      const order = await pos.openOrder({ channel: 'counter' });
      const line = (await pos.addLine(order.id, { menuItemId: agua })).lines?.[0];
      expect(line?.unit_price).toBe(newPrice);
    } finally {
      await api.call('updateMenuItem', { path: { id: agua }, body: { price: before.price } });
    }
  });

  it('what this device sells reaches the server as it is, and comes back the same', async () => {
    const one = await paired('S');
    const pos = one.local.actingAs(waiter);
    const opened = await pos.openOrder({ channel: 'counter', note: 'para llevar, sin hielo' });
    await pos.addLine(opened.id, { menuItemId: agua, qty: '3' as never });
    const mine = await pos.sendLines(opened.id);

    const answer = await one.push();
    expect(answer.results).toEqual([
      { entity: 'order', id: opened.id, outcome: 'applied', flags: [], code: null, message: null },
    ]);
    expect((await one.local.read(q.outbox())).count).toBe(0);

    // The pull brings the server's copy of its own order: the same document, to the centavo
    // and to the letter. What the screen showed before the push is what the server stored.
    await one.sync.syncNow();
    const stored = await theOrder(one.local, opened.id);
    expect(stored).toEqual(mine);
    expect(stored).toEqual(await one.api.call('getOrder', { path: { id: opened.id } }));
    expect(totalsMatch(stored)).toBe(true);
    // Pushing again, and pulling again, changes nothing.
    await one.sync.syncNow();
    expect(await one.local.read(q.order(opened.id))).toEqual(stored);
  });

  it("another device's order arrives with the next pull, and so does each change to it", async () => {
    const mine = await paired('M');
    const theirs = await paired('T');
    const seen = vi.fn();
    mine.local.subscribe(seen);

    const pos = theirs.local.actingAs(waiter);
    const table = (await theirs.local.read(q.floor())).areas[0]?.tables.at(-1)?.table;
    if (!table) throw new Error('the demo has tables');
    const opened = await pos.openOrder({ channel: 'dine_in', tableId: table.id, guests: 4 });
    await theirs.push();

    await mine.sync.syncNow();
    const onMyFloor = () =>
      mine.local.read(q.floor()).then((floor) =>
        floor.areas
          .flatMap((area) => area.tables)
          .find((each) => each.table.id === table.id)
          ?.orders.find((order) => order.id === opened.id),
      );
    expect(await onMyFloor()).toMatchObject({ folio: opened.folio, guests: 4 });
    expect(seen).toHaveBeenCalled();
    expect([...(seen.mock.lastCall?.[0] as Set<string>)]).toContain(`order:${opened.id}`);

    await pos.addLine(opened.id, { menuItemId: agua });
    await theirs.push();
    await mine.sync.syncNow();
    expect((await onMyFloor())?.lines).toHaveLength(1);
  });

  it("two devices change one order: nothing is lost, and both end with the server's order", async () => {
    const a = await paired('A');
    const b = await paired('C');
    const posA = a.local.actingAs(waiter);
    const posB = b.local.actingAs(waiter);
    const opened = await posA.openOrder({ channel: 'counter' });
    await posA.addLine(opened.id, { menuItemId: agua });
    await a.push();
    await b.sync.syncNow();

    // Both add a dish without seeing the other. B also writes a note. B pushes first.
    await posA.addLine(opened.id, { menuItemId: agua, note: 'de A' });
    await posB.addLine(opened.id, { menuItemId: agua, note: 'de B' });
    await posB.setOrderNote(opened.id, 'cumpleaños');
    expect((await b.push()).results[0]?.outcome).toBe('merged');

    // A pulls with its own line still waiting: it sees B's line at once, and keeps its own.
    await a.sync.syncNow();
    const merged = await theOrder(a.local, opened.id);
    expect(merged.lines?.map((line) => line.note).sort()).toEqual(['de A', 'de B', null].sort());
    expect(merged.note).toBe('cumpleaños');
    expect((await a.local.read(q.outbox())).count).toBe(1);

    // A pushes the merged order; the server has nothing to object to.
    const answer = await a.push();
    expect(answer.results[0]).toMatchObject({ outcome: 'merged', flags: [] });
    await a.sync.syncNow();
    await b.sync.syncNow();
    const onA = await a.local.read(q.order(opened.id));
    const onB = await b.local.read(q.order(opened.id));
    expect(onA).toEqual(onB);
    expect(onA?.lines).toHaveLength(3);
    // What A showed while its line was still waiting is what the server ended with.
    expect(onA?.totals).toEqual(merged.totals);
    expect(onA?.lines).toEqual(merged.lines);
    const server = await a.api.call('getOrder', { path: { id: opened.id } });
    expect(onA).toEqual(server);
  });

  it('interrupted while saving what it pulled, it ends exactly like a device that was not', async () => {
    const other = await paired('O');
    const steady = await paired('Q');
    const cut = await paired('K');
    const pos = other.local.actingAs(waiter);
    for (let n = 0; n < 5; n += 1) {
      const order = await pos.openOrder({ channel: 'counter' });
      await pos.addLine(order.id, { menuItemId: agua });
    }
    await other.push();

    // The app is killed between asking and saving: the transaction never happens.
    const realBatch = cut.db.batch.bind(cut.db);
    const batch = vi.spyOn(cut.db, 'batch').mockRejectedValueOnce(new Error('killed'));
    await cut.sync.syncNow();
    expect(cut.sync.getState().problem).toBe('failed');
    batch.mockImplementation(realBatch);
    // It starts again (a new engine on the same file) and asks from the cursor it kept.
    const again = device(cut.db);
    await again.sync.syncNow();
    await steady.sync.syncNow();

    const dump = async (one: Device) => ({
      orders: await one.db.query(`SELECT id, status, total, due, doc FROM pos_order ORDER BY id`),
      payments: await one.db.query(`SELECT * FROM pos_payment ORDER BY id`),
      shifts: await one.db.query(`SELECT id, status, doc FROM pos_shift ORDER BY id`),
      cursor: await one.db.query(`SELECT value FROM local_state WHERE key = 'cursor'`),
      menu: await one.db.query(`SELECT * FROM menu_item ORDER BY id`),
    });
    expect(await dump(again)).toEqual(await dump(steady));
    expect((await again.local.check()).problems).toEqual([]);
  });

  it('a device that starts in the middle of a shift expects the same cash as the server', async () => {
    // The demo's shift is open, with a cash-out, its correction and an order already paid in
    // cash: none of it is an open order. Since contract v0.3 the snapshot carries them.
    const { local, api } = await paired('M');
    const shifts = await local.read(q.openShifts());
    const report = await api.call('getShiftReport', { path: { id: shifts[0]?.id ?? '' } });
    const cash = await local.read(q.shiftCash(report.shift.id));
    expect(cash?.complete).toBe(true);
    expect(cash?.expected).toBe(report.expected_cash);
    expect(cash?.movements.map((each) => each.id).sort()).toEqual(
      report.cash_movements.map((each) => each.id).sort(),
    );
    expect(cash?.cashPayments).toBeGreaterThan(0);
    // And it can reprint: the order paid before it arrived is on the device, whole.
    const snapshot = await api.call('getPosSnapshot', { query: { location_id: locationId } });
    const paid = snapshot.shift_orders.find((order) => order.status === 'closed');
    if (!paid) throw new Error('the demo has an order closed in the open shift');
    expect(await theOrder(local, paid.id)).toEqual(paid);
    expect((await local.check()).problems).toEqual([]);
  });

  it('a changed receipt header reaches the device with the next pull', async () => {
    const { local, sync, api } = await paired('H');
    const before = await local.read(q.location());
    if (!before) throw new Error('the device has its location');
    const receipt = { ...before.receipt, trade_name: 'El Güero de la esquina' };
    await api.call('updateLocation', { path: { id: before.id }, body: { receipt } });
    try {
      await sync.syncNow();
      expect((await local.read(q.location()))?.receipt?.trade_name).toBe('El Güero de la esquina');
    } finally {
      await api.call('updateLocation', {
        path: { id: before.id },
        body: { receipt: before.receipt ?? {} },
      });
    }
  });

  it('interrupted in the middle of an answer, it keeps what it had and tries again', async () => {
    const one = await paired('I');
    const other = await paired('J');
    const order = await other.local.actingAs(waiter).openOrder({ channel: 'counter' });
    await other.push();

    // The connection drops while the page is on its way: the answer never completes.
    const cutOff = createApiClient({
      baseUrl,
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        const body = await response.text();
        return new Response(body.slice(0, Math.floor(body.length / 2)), response);
      },
    });
    const cursor = await one.local.incoming.cursor();
    const broken = createSyncEngine({
      api: cutOff,
      local: one.local,
      connectivity: createConnectivity({ probe: () => Promise.resolve() }),
      context: () => ({ locationId }),
    });
    await broken.syncNow();
    expect(broken.getState().problem).toBe('failed');
    expect(await one.local.incoming.cursor()).toBe(cursor);
    expect(await one.local.read(q.order(order.id))).toBeNull();

    await one.sync.syncNow();
    expect((await one.local.read(q.order(order.id)))?.folio).toBe(order.folio);
  });
});
