import {
  type ApiClient,
  type CashMovement,
  centavos,
  createApiClient,
  type Order,
  type PushRequest,
  type Shift,
} from '@tamal/api-client';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDb, type TestDb } from '../db/drivers/node.testing';
import { createLocalStore, type LocalStore, q } from './index';
import { canStartMockApi, type MockApi, startMockApi } from './mockApi.testing';
import { createPusher, type Pusher } from './push';

/**
 * Two or three devices and one server, and everything that can go wrong between them.
 *
 * Each run is a random script: people sell, edit, charge, move cash and close drawers on any
 * device; devices push and pull in any order; a push loses its request, loses its answer,
 * arrives twice, arrives again much later, or the app is killed before or after the server
 * took it. Then every device is left to finish, and the test checks what the ticket is
 * about:
 *
 * - **Everyone holds the same documents**: each device's copy of every order, shift and cash
 *   movement of the run is, byte for byte, the server's.
 * - **Nothing is lost**: every order, line, payment, shift and cash movement that a person
 *   created on any device is on the server.
 * - **Nothing is doubled**: no line, payment or event appears twice in an order.
 * - **Nothing is sent again once it was confirmed**, and a key never names two contents.
 * - **Nothing is refused**, and no payment is marked as arriving after its drawer was closed.
 *
 * The server is the real mock API, which merges with the real engine (`packages/pos-core`),
 * so what converges here is what will converge against the backend.
 */

type Fault =
  /** The request never leaves: the server knows nothing. */
  | 'lostRequest'
  /** The server takes it; the answer never arrives. */
  | 'lostAnswer'
  /** Something on the way sends it twice; the second answer arrives. */
  | 'twice'
  /** The app is killed before the request leaves. */
  | 'killedBefore'
  /** The app is killed after the server took it, before it heard so. */
  | 'killedAfter'
  /** Nothing breaks, and a person edits one of the orders while the push is in the air. */
  | 'editedMeanwhile';

interface Wire {
  /** What goes wrong with the next push. */
  fault: Fault | null;
  /** What a person does on the device while the next push is in the air. */
  meanwhile: (() => Promise<void>) | null;
  /** Resolves when a push reached the point where the app is killed. */
  killed: Promise<void>;
  /** Every push that left, for the replays: the same bytes arrive again much later. */
  left: { url: string; init: RequestInit }[];
  /** What broke a rule of the wire, if anything did. */
  broken: string[];
}

const pushedDocs = (body: PushRequest): { id: string; text: string }[] =>
  [...(body.shifts ?? []), ...(body.orders ?? []), ...(body.cash_movements ?? [])].map((doc) => ({
    id: doc.id,
    text: JSON.stringify(doc),
  }));

/** A `fetch` that does to a push what the script says, and watches what crosses it. */
function wire(): { wire: Wire; fetch: typeof fetch } {
  let reached: () => void = () => undefined;
  const self: Wire = {
    fault: null,
    meanwhile: null,
    killed: new Promise<void>((resolve) => {
      reached = resolve;
    }),
    left: [],
    broken: [],
  };
  const never = new Promise<Response>(() => undefined);
  /** The content of each document the device knows the server has. */
  const confirmed = new Set<string>();
  const contentOfKey = new Map<string, string>();

  const doFetch: typeof fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith('/v1/pos/sync/push')) return fetch(url, init);
    // The api client's own timeout must not touch a request the script holds.
    const request: RequestInit = { ...init, signal: null };
    const fault = self.fault;
    self.fault = null;

    if (typeof init.body !== 'string') throw new Error('a push is JSON text');
    const docs = pushedDocs(JSON.parse(init.body) as PushRequest);
    const key = new Headers(init.headers).get('Idempotency-Key') ?? '';
    const content = docs.map((doc) => doc.text).join('\n');
    if (key === '') self.broken.push('a push left without a key');
    if (contentOfKey.has(key) && contentOfKey.get(key) !== content) {
      self.broken.push(`the key ${key} named two different pushes`);
    }
    contentOfKey.set(key, content);
    for (const doc of docs) {
      if (confirmed.has(doc.text)) {
        self.broken.push(`${doc.id} was sent again after the server confirmed that very content`);
      }
    }

    if (fault === 'lostRequest') throw new TypeError('fetch failed');
    if (fault === 'killedBefore') {
      reached();
      return never;
    }
    self.left.push({ url, init: request });
    let answer = await fetch(url, request);
    if (fault === 'twice') answer = await fetch(url, request);
    if (fault === 'lostAnswer') throw new TypeError('fetch failed');
    if (fault === 'killedAfter') {
      reached();
      return never;
    }
    if (fault === 'editedMeanwhile') await self.meanwhile?.();
    self.meanwhile = null;
    if (answer.ok) for (const doc of docs) confirmed.add(doc.text);
    return answer;
  };
  return { wire: self, fetch: doFetch };
}

interface Device {
  db: TestDb;
  local: LocalStore;
  api: ApiClient;
  pusher: Pusher;
  wire: Wire;
  clock: { now: number };
  staffId: string;
  maxDocuments: number;
}

let mock: MockApi | undefined;
let locationId = '';
let staff: string[] = [];
let dishes: string[] = [];
let devicesMade = 0;

/** Starts, or starts again on the same database: what a killed app does when it is reopened. */
function boot(db: TestDb, clock: { now: number }, staffId: string, maxDocuments: number): Device {
  const { wire: line, fetch: doFetch } = wire();
  const api = createApiClient({
    baseUrl: mock?.url ?? '',
    appVersion: '0.1.0',
    timeoutMs: 5000,
    fetch: doFetch,
  });
  const local = createLocalStore({ open: () => Promise.resolve(db), now: () => clock.now });
  const pusher = createPusher({ api, local, now: () => clock.now, maxDocuments });
  return { db, local, api, pusher, wire: line, clock, staffId, maxDocuments };
}

async function pull(device: Device): Promise<void> {
  for (;;) {
    const cursor = await device.local.incoming.cursor();
    if (cursor === null) throw new Error('no cursor');
    const page = await device.api.call('pullPosChanges', {
      query: { location_id: locationId, cursor, limit: 100 },
    });
    expect(page.reset_required ?? false).toBe(false);
    const report = await device.local.incoming.pull(page);
    expect(report.failed).toEqual([]);
    if (!page.has_more) return;
  }
}

async function pair(index: number, skewMs: number, maxDocuments: number): Promise<Device> {
  devicesMade += 1;
  const clock = { now: Date.now() + skewMs };
  const device = boot(openTestDb(), clock, staff[index % staff.length] ?? '', maxDocuments);
  const snapshot = await device.api.call('getPosSnapshot', { query: { location_id: locationId } });
  await device.local.incoming.snapshot(snapshot);
  // A prefix of its own, as pairing gives: two devices never issue the same folio.
  await device.local.device.pair(`P${devicesMade.toString(36).toUpperCase()}`);
  return device;
}

type Step =
  | { do: 'sell'; device: number; lines: number }
  | { do: 'line' | 'void' | 'note' | 'guests' | 'pay' | 'close'; device: number; pick: number }
  | { do: 'drawer' | 'cash' | 'pull' | 'replay'; device: number }
  | { do: 'push'; device: number; fault: Fault | null };

const device = fc.nat({ max: 2 });
const pick = fc.nat({ max: 50 });
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({ do: fc.constant('sell' as const), device, lines: fc.nat({ max: 3 }) }),
  },
  {
    weight: 14,
    arbitrary: fc.record({
      do: fc.constantFrom(
        'line' as const,
        'void' as const,
        'note' as const,
        'guests' as const,
        'pay' as const,
        'close' as const,
      ),
      device,
      pick,
    }),
  },
  {
    weight: 8,
    arbitrary: fc.record({
      do: fc.constantFrom(
        'drawer' as const,
        'cash' as const,
        'pull' as const,
        'pull' as const,
        'replay' as const,
      ),
      device,
    }),
  },
  {
    weight: 10,
    arbitrary: fc.record({
      do: fc.constant('push' as const),
      device,
      fault: fc.oneof(
        { weight: 4, arbitrary: fc.constant(null) },
        {
          weight: 5,
          arbitrary: fc.constantFrom<Fault>(
            'lostRequest',
            'lostAnswer',
            'twice',
            'killedBefore',
            'killedAfter',
            'editedMeanwhile',
            'editedMeanwhile',
          ),
        },
      ),
    }),
  },
);

interface Made {
  orders: Set<string>;
  lines: Map<string, Set<string>>;
  payments: Map<string, Set<string>>;
  shifts: Set<string>;
  cash: Set<string>;
}

const idsOf = (items: readonly { id: string }[] | undefined): string[] =>
  (items ?? []).map((item) => item.id);

/** A command that the rules of the POS refuse (a closed order, no drawer) is a tap on nothing. */
async function attempt<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Error && error.name === 'PosError') return null;
    throw error;
  }
}

async function play(devices: Device[], steps: readonly Step[], made: Made): Promise<void> {
  const orders: string[] = [];
  const noteOrder = (order: Order | null) => {
    if (order === null) return;
    const lines = made.lines.get(order.id) ?? new Set<string>();
    for (const id of idsOf(order.lines)) lines.add(id);
    made.lines.set(order.id, lines);
    const payments = made.payments.get(order.id) ?? new Set<string>();
    for (const id of idsOf(order.payments)) payments.add(id);
    made.payments.set(order.id, payments);
  };

  for (const each of steps) {
    const index = each.device % devices.length;
    let self = devices[index];
    if (self === undefined) throw new Error('no device');
    self.clock.now += 700;
    const pos = self.local.actingAs(self.staffId);
    const chosen = 'pick' in each ? orders[each.pick % Math.max(1, orders.length)] : undefined;

    if (each.do === 'sell') {
      const opened = await pos.openOrder({ channel: 'counter' });
      orders.push(opened.id);
      made.orders.add(opened.id);
      noteOrder(opened);
      for (let line = 0; line < each.lines; line += 1) {
        noteOrder(await pos.addLine(opened.id, { menuItemId: dishes[line % dishes.length] ?? '' }));
      }
    } else if (each.do === 'drawer') {
      const open = await self.local.read(q.deviceShift());
      const shift =
        open === null
          ? await attempt(() => pos.openShift({ openingFloat: centavos(50_000) }))
          : await attempt(() => pos.closeShift(open.id, { countedCash: centavos(50_000) }));
      if (shift !== null) made.shifts.add(shift.id);
    } else if (each.do === 'cash') {
      const movement = await attempt(() =>
        pos.addCashMovement({ kind: 'cash_out', amount: centavos(1500), reasonCode: 'change' }),
      );
      if (movement !== null) made.cash.add(movement.id);
    } else if (each.do === 'pull') {
      await pull(self);
    } else if (each.do === 'replay') {
      // A push from long ago arrives again, after everything that was sent since.
      const old = self.wire.left[0];
      if (old !== undefined) await fetch(old.url, old.init);
    } else if (each.do === 'push') {
      self.wire.fault = each.fault;
      self.pusher.wake('person');
      if (each.fault === 'killedBefore' || each.fault === 'killedAfter') {
        if ((await self.local.read(q.outbox())).waiting === 0) {
          self.wire.fault = null;
          continue;
        }
        void self.pusher.run();
        await self.wire.killed;
        // The app is gone mid-push. It is opened again, on what it had saved.
        self = boot(self.db, self.clock, self.staffId, self.maxDocuments);
        devices[index] = self;
      } else {
        // The waiter taps while the request is in the air: one more dish on the last order.
        const last = orders.at(-1);
        self.wire.meanwhile = async () => {
          if (last === undefined) return;
          noteOrder(await attempt(() => pos.addLine(last, { menuItemId: dishes[0] ?? '' })));
        };
        await self.pusher.run();
        self.wire.fault = null;
        self.wire.meanwhile = null;
      }
    } else if (chosen !== undefined) {
      const order = await self.local.read(q.order(chosen));
      if (order === null) continue; // this device has not heard of that order yet
      if (each.do === 'line') {
        noteOrder(
          await attempt(() =>
            pos.addLine(chosen, { menuItemId: dishes[each.pick % dishes.length] ?? '' }),
          ),
        );
      } else if (each.do === 'void') {
        const line = (order.lines ?? []).find((one) => one.void == null);
        if (line !== undefined) {
          await attempt(() =>
            pos.voidLine(chosen, line.id, { reasonCode: 'mistake', wasPrepared: false }),
          );
        }
      } else if (each.do === 'note') {
        await attempt(() => pos.setOrderNote(chosen, `Nota ${each.pick}`));
      } else if (each.do === 'guests') {
        await attempt(() => pos.setGuests(chosen, 1 + (each.pick % 8)));
      } else if (each.do === 'pay') {
        if (order.totals.due > 0) {
          noteOrder(
            await attempt(() =>
              pos.addPayment(chosen, { method: 'card', amount: order.totals.due }),
            ),
          );
        }
      } else {
        await attempt(() => pos.closeOrder(chosen));
      }
    }
  }
}

/** Everyone sends what they hold and hears what the others sent, with nothing in the way. */
async function settleDown(devices: Device[]): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    for (const self of devices) {
      self.wire.fault = null;
      for (let tries = 0; tries < 50; tries += 1) {
        self.pusher.wake('person');
        const outcome = await self.pusher.run();
        if (outcome === 'empty' || outcome === 'sent') break;
        self.clock.now += 1000;
      }
      await pull(self);
    }
  }
}

async function docsOn(
  self: Device,
  table: string,
  ids: ReadonlySet<string>,
): Promise<Map<string, unknown>> {
  const rows = await self.db.query(`SELECT id, doc FROM ${table}`);
  return new Map(
    rows
      .filter((row) => ids.has(String(row.id)))
      .map((row) => [String(row.id), JSON.parse(String(row.doc))]),
  );
}

const RUNS = Number(process.env.TAMAL_PROPERTY_RUNS ?? 150);

describe.skipIf(!canStartMockApi)('devices and one server, with everything going wrong', () => {
  beforeAll(async () => {
    mock = await startMockApi();
    const api = createApiClient({ baseUrl: mock.url });
    locationId = (await api.call('getMe')).locations[0]?.id ?? '';
    const snapshot = await api.call('getPosSnapshot', { query: { location_id: locationId } });
    staff = snapshot.staff.map((person) => person.id);
    const groups = new Map(snapshot.modifier_groups.map((group) => [group.id, group]));
    dishes = snapshot.menu_items
      .filter(
        (item) =>
          item.is_available !== false &&
          (item.modifier_group_ids ?? []).every((id) => (groups.get(id)?.min_select ?? 0) === 0),
      )
      .map((item) => item.id)
      .slice(0, 4);
    expect(staff.length).toBeGreaterThan(0);
    expect(dishes.length).toBeGreaterThan(0);
  }, 120_000);

  afterAll(() => {
    mock?.stop();
  });

  it('converge: the same documents everywhere, nothing lost, nothing twice', async () => {
    const counted = { steps: 0, pushes: 0, faults: 0, kills: 0, orders: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 3 }),
        fc.array(fc.integer({ min: -90_000, max: 90_000 }), { minLength: 3, maxLength: 3 }),
        fc.array(fc.constantFrom(1, 2, 3, 100), { minLength: 3, maxLength: 3 }),
        fc.array(step, { minLength: 5, maxLength: 45 }),
        async (count, skews, sizes, steps) => {
          // Where the run starts in the server's sequence: everything after is the run's.
          const start = await createApiClient({ baseUrl: mock?.url ?? '' }).call('getPosSnapshot', {
            query: { location_id: locationId },
          });
          const devices: Device[] = [];
          for (let index = 0; index < count; index += 1) {
            devices.push(await pair(index, skews[index] ?? 0, sizes[index] ?? 100));
          }
          const made: Made = {
            orders: new Set(),
            lines: new Map(),
            payments: new Map(),
            shifts: new Set(),
            cash: new Set(),
          };
          await play(devices, steps, made);
          await settleDown(devices);

          counted.steps += steps.length;
          counted.orders += made.orders.size;
          for (const each of steps) {
            if (each.do !== 'push') continue;
            counted.pushes += 1;
            if (each.fault !== null) counted.faults += 1;
            if (each.fault === 'killedBefore' || each.fault === 'killedAfter') counted.kills += 1;
          }

          // What the server holds of this run.
          const server = {
            orders: new Map<string, Order>(),
            shifts: new Map<string, Shift>(),
            cash: new Map<string, CashMovement>(),
          };
          const reader = createApiClient({ baseUrl: mock?.url ?? '' });
          let cursor = start.cursor;
          for (;;) {
            const page = await reader.call('pullPosChanges', {
              query: { location_id: locationId, cursor, limit: 200 },
            });
            for (const order of page.changes.orders ?? []) server.orders.set(order.id, order);
            for (const shift of page.changes.shifts ?? []) server.shifts.set(shift.id, shift);
            for (const one of page.changes.cash_movements ?? []) server.cash.set(one.id, one);
            cursor = page.cursor;
            if (!page.has_more) break;
          }

          // Nothing is lost.
          for (const id of made.orders) {
            const order = server.orders.get(id);
            expect(order, `order ${id} is on the server`).toBeDefined();
            const lines = idsOf(order?.lines);
            const payments = idsOf(order?.payments);
            for (const line of made.lines.get(id) ?? []) expect(lines).toContain(line);
            for (const payment of made.payments.get(id) ?? []) expect(payments).toContain(payment);
            // Nothing is doubled.
            expect(new Set(lines).size).toBe(lines.length);
            expect(new Set(payments).size).toBe(payments.length);
            const events = idsOf(order?.events);
            expect(new Set(events).size).toBe(events.length);
            // The drawer was never closed on the server before one of its payments arrived.
            expect(order?.flags ?? []).not.toContain('shift_closed');
            expect(order?.flags ?? []).not.toContain('duplicate_folio');
          }
          for (const id of made.shifts) expect(server.shifts.has(id), `shift ${id}`).toBe(true);
          for (const id of made.cash) {
            expect(server.cash.has(id), `cash movement ${id}`).toBe(true);
            expect(server.cash.get(id)?.flags ?? []).not.toContain('shift_closed');
          }

          // Everyone holds the same documents, and nothing waits or was refused anywhere.
          for (const self of devices) {
            expect(await self.local.read(q.outbox())).toMatchObject({ count: 0, refused: 0 });
            expect(self.wire.broken).toEqual([]);
            expect(await docsOn(self, 'pos_order', made.orders)).toEqual(
              new Map([...made.orders].map((id) => [id, server.orders.get(id)])),
            );
            expect(await docsOn(self, 'pos_shift', made.shifts)).toEqual(
              new Map([...made.shifts].map((id) => [id, server.shifts.get(id)])),
            );
            expect(await docsOn(self, 'pos_cash_movement', made.cash)).toEqual(
              new Map([...made.cash].map((id) => [id, server.cash.get(id)])),
            );
            expect((await self.local.check()).problems).toEqual([]);
            self.db.close();
          }
        },
      ),
      {
        numRuns: RUNS,
        endOnFailure: true,
        // To see one failure again: the seed and the path that the failure printed.
        ...(process.env.TAMAL_PROPERTY_SEED === undefined
          ? {}
          : { seed: Number(process.env.TAMAL_PROPERTY_SEED) }),
        ...(process.env.TAMAL_PROPERTY_PATH === undefined
          ? {}
          : { path: process.env.TAMAL_PROPERTY_PATH }),
      },
    );
    // The scripts did what they are for: a run that never pushed proves nothing.
    expect(counted.orders).toBeGreaterThan(RUNS);
    expect(counted.faults).toBeGreaterThan(RUNS);
    console.info(
      `${RUNS} runs: ${counted.steps} steps, ${counted.orders} orders, ${counted.pushes} pushes, ` +
        `${counted.faults} of them broken on the way, ${counted.kills} with the app killed.`,
    );
  }, 600_000);
});
