import {
  type ApiClient,
  ApiError,
  type ApiErrorCode,
  type Order,
  type PosSnapshot,
  type PullResponse,
} from '@tamal/api-client';
import { device, open } from '@tamal/pos-documents/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Connectivity, createConnectivity } from '../connectivity/connectivity';
import {
  fromServer,
  id,
  LOCATION,
  pullOf,
  snapshotOf,
  STAFF,
  T0,
  testStore,
  type TestStore,
} from './fixtures.testing';
import { q } from './index';
import type { PushOutcome } from './push';
import { createSyncEngine, type SyncEngine, syncStatus } from './sync';

function apiError(code: ApiErrorCode, status = 0): ApiError {
  return new ApiError({
    operation: 'pullPosChanges',
    code,
    status,
    message: code,
    messageEs: code,
  });
}

type Answer<T> = T | Error | (() => T | Promise<T>);

/** A server made of the answers a test lines up. It fails the test when asked for more. */
function fakeServer() {
  const snapshots: Answer<PosSnapshot>[] = [];
  const pulls: Answer<PullResponse>[] = [];
  const calls: string[] = [];
  let everyPull: PullResponse | null = null;

  async function give<T>(queue: Answer<T>[], what: string): Promise<T> {
    const next = queue.shift();
    if (next === undefined) throw new Error(`The test did not expect another ${what}.`);
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? (next as () => T | Promise<T>)() : next;
  }

  const api = {
    call: vi.fn((name: string, args: { query: { cursor?: string } }) => {
      if (name === 'getPosSnapshot') {
        calls.push('snapshot');
        return give(snapshots, 'snapshot');
      }
      calls.push(`pull ${args.query.cursor ?? ''}`);
      if (pulls.length === 0 && everyPull !== null) return Promise.resolve(everyPull);
      return give(pulls, 'pull');
    }),
  } as unknown as ApiClient;

  return {
    api,
    calls,
    snapshots,
    pulls,
    /** From now on, every pull that was not lined up answers this. */
    quiet(cursor: string) {
      everyPull = pullOf(cursor);
    },
  };
}

interface Rig extends TestStore {
  server: ReturnType<typeof fakeServer>;
  sync: SyncEngine;
  connectivity: Connectivity;
  context: { locationId: string } | null;
}

function rig(store: TestStore = testStore()): Rig {
  const server = fakeServer();
  const connectivity = createConnectivity({ probe: () => Promise.resolve() });
  const self: Rig = {
    ...store,
    server,
    connectivity,
    context: { locationId: LOCATION.id },
    sync: undefined as unknown as SyncEngine,
  };
  self.sync = createSyncEngine({
    api: server.api,
    local: store.local,
    connectivity,
    context: () => self.context,
    now: () => store.clock.now,
  });
  return self;
}

function serverOrder(folio: string): Order {
  return fromServer(open(device(2, T0 - 1000), folio));
}

describe('the first load', () => {
  it('takes the snapshot, then pulls from its cursor until there is no more', async () => {
    const { sync, server, local } = rig();
    server.snapshots.push(snapshotOf({ cursor: '10' }));
    server.pulls.push(
      pullOf('11', { orders: [serverOrder('A-0001')] }, true),
      pullOf('12', { orders: [serverOrder('A-0002')] }, true),
      pullOf('12'),
    );
    expect(syncStatus(sync.getState())).toBe('off');
    await sync.syncNow();

    expect(server.calls).toEqual(['snapshot', 'pull 10', 'pull 11', 'pull 12']);
    expect((await local.read(q.menu())).items).toHaveLength(5);
    expect((await local.read(q.openOrders())).map((order) => order.folio).sort()).toEqual([
      'A-0001',
      'A-0002',
    ]);
    expect(sync.getState()).toMatchObject({
      active: true,
      phase: 'idle',
      hasSnapshot: true,
      problem: null,
      lastSyncedAt: T0,
      clockSkewMs: 0,
    });
    expect(syncStatus(sync.getState())).toBe('upToDate');
  });

  it('says it is syncing while the snapshot is on its way', async () => {
    const { sync, server } = rig();
    let release: (snapshot: PosSnapshot) => void = () => undefined;
    server.snapshots.push(() => new Promise<PosSnapshot>((resolve) => (release = resolve)));
    server.quiet('10');
    const seen: string[] = [];
    sync.subscribe(() => seen.push(`${sync.getState().phase}:${syncStatus(sync.getState())}`));
    const done = sync.syncNow();
    await vi.waitFor(() => {
      expect(sync.getState().phase).toBe('snapshot');
    });
    expect(sync.getState().hasSnapshot).toBe(false);
    expect(syncStatus(sync.getState())).toBe('syncing');
    release(snapshotOf());
    await done;
    expect(seen.at(-1)).toBe('idle:upToDate');
  });

  it('with no network and nothing on the device, says there is no data and asks nothing', async () => {
    const { sync, server, connectivity } = rig();
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    const stop = connectivity.start();
    window.dispatchEvent(new Event('offline'));
    await sync.syncNow();
    expect(server.calls).toEqual([]);
    expect(sync.getState()).toMatchObject({ hasSnapshot: false, problem: 'unreachable' });
    expect(syncStatus(sync.getState())).toBe('noData');
    stop();
    vi.unstubAllGlobals();
  });

  it('does nothing while there is nobody to sync for, and never opens the database', async () => {
    const self = rig();
    self.context = null;
    await self.sync.syncNow();
    expect(self.server.calls).toEqual([]);
    expect(self.db.statements).toEqual({ reads: 0, writes: 0 });
    expect(self.sync.getState().active).toBe(false);
  });
});

describe('a refresh', () => {
  async function loaded(): Promise<Rig> {
    const self = rig();
    self.server.snapshots.push(snapshotOf({ cursor: '10' }));
    self.server.pulls.push(pullOf('10'));
    await self.sync.syncNow();
    self.server.calls.length = 0;
    return self;
  }

  it('starts from the cursor on the device, also after the app was closed', async () => {
    const first = await loaded();
    first.server.pulls.push(pullOf('15', { orders: [serverOrder('A-0001')] }));
    await first.sync.syncNow();

    // The app is closed and opened again: a new store and a new engine on the same file.
    const { createLocalStore } = await import('./index');
    const second = rig({
      db: first.db,
      clock: first.clock,
      local: createLocalStore({ open: () => Promise.resolve(first.db) }),
    });
    second.server.pulls.push(pullOf('15'));
    await second.sync.syncNow();
    expect(second.server.calls).toEqual(['pull 15']);
    expect(second.sync.getState().hasSnapshot).toBe(true);
  });

  it('with no network, keeps what is on the device and says it is offline', async () => {
    const { sync, server, local } = await loaded();
    server.pulls.push(apiError('network_error'));
    await sync.syncNow();
    expect(sync.getState()).toMatchObject({ problem: 'unreachable', hasSnapshot: true });
    expect(syncStatus(sync.getState())).toBe('offline');
    expect((await local.read(q.menu())).items).toHaveLength(5);
    // The network is back.
    server.pulls.push(pullOf('10'));
    await sync.syncNow();
    expect(syncStatus(sync.getState())).toBe('upToDate');
  });

  it('interrupted between two pages, continues from the page it did not finish', async () => {
    const { sync, server, local } = await loaded();
    const page1 = pullOf('11', { orders: [serverOrder('A-0001')] }, true);
    const page2 = pullOf('12', { orders: [serverOrder('A-0002')] }, true);
    const page3 = pullOf('13', { orders: [serverOrder('A-0003')] });
    server.pulls.push(page1, apiError('timeout'));
    await sync.syncNow();
    expect(await local.incoming.cursor()).toBe('11');
    expect(await local.read(q.openOrders())).toHaveLength(1);

    server.pulls.push(page2, page3);
    await sync.syncNow();
    expect(server.calls).toEqual(['pull 10', 'pull 11', 'pull 11', 'pull 12']);
    expect((await local.read(q.openOrders())).map((order) => order.folio).sort()).toEqual([
      'A-0001',
      'A-0002',
      'A-0003',
    ]);
  });

  it('interrupted while saving a page, asks for that page again and ends the same', async () => {
    const self = await loaded();
    const page = pullOf('11', { orders: [serverOrder('A-0001'), serverOrder('A-0002')] });
    // The save fails once, as when the app is killed before the transaction is confirmed.
    const realBatch = self.db.batch.bind(self.db);
    const batch = vi.spyOn(self.db, 'batch').mockRejectedValueOnce(new Error('killed'));
    self.server.pulls.push(page);
    await self.sync.syncNow();
    expect(self.sync.getState().problem).toBe('failed');
    expect(await self.local.incoming.cursor()).toBe('10');
    expect(await self.local.read(q.openOrders())).toEqual([]);

    batch.mockImplementation(realBatch);
    self.server.pulls.push(fromServer(page));
    await self.sync.syncNow();
    expect(self.server.calls).toEqual(['pull 10', 'pull 10']);
    expect(await self.local.incoming.cursor()).toBe('11');
    expect(await self.local.read(q.openOrders())).toHaveLength(2);
    expect((await self.local.check()).problems).toEqual([]);
  });

  it('takes a new snapshot when the server says the cursor is too old, after pushing', async () => {
    const { sync, server, local } = await loaded();
    const stale = serverOrder('A-0001');
    await local.incoming.pull(pullOf('10', { orders: [stale] }));
    const pushed: string[] = [];
    sync.setPusher({
      run() {
        pushed.push(`push after ${server.calls.at(-1) ?? 'nothing'}`);
        return Promise.resolve(undefined);
      },
    });
    server.pulls.push({ ...pullOf('0'), reset_required: true }, pullOf('90'));
    server.snapshots.push(snapshotOf({ cursor: '90', open_orders: [serverOrder('A-0009')] }));
    await sync.syncNow();

    expect(server.calls).toEqual(['pull 10', 'snapshot', 'pull 90']);
    // Once at the start of the cycle, and again before the snapshot the server asked for.
    expect(pushed).toEqual(['push after nothing', 'push after pull 10']);
    expect((await local.read(q.openOrders())).map((order) => order.folio)).toEqual(['A-0009']);
    expect(await local.incoming.cursor()).toBe('90');
  });

  it('pushes before it pulls, and never both at once', async () => {
    const { sync, server } = await loaded();
    const order: string[] = [];
    sync.setPusher({
      async run() {
        order.push('push starts');
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push('push ends');
        return undefined;
      },
    });
    server.pulls.push(() => {
      order.push('pull');
      return pullOf('10');
    });
    await sync.syncNow();
    expect(order).toEqual(['push starts', 'push ends', 'pull']);
  });

  it('runs one cycle at a time: asking again while one runs adds exactly one more', async () => {
    const { sync, server } = await loaded();
    server.quiet('10');
    await Promise.all([sync.syncNow(), sync.syncNow(), sync.syncNow()]);
    expect(server.calls).toEqual(['pull 10', 'pull 10']);
  });

  it('stops asking, and says why, when the server no longer knows the device or the app is too old', async () => {
    const { sync, server } = await loaded();
    server.pulls.push(apiError('unauthenticated', 401));
    await sync.syncNow();
    expect(sync.getState().problem).toBe('unauthenticated');
    expect(syncStatus(sync.getState())).toBe('attention');
    server.pulls.push(apiError('upgrade_required', 426));
    await sync.syncNow();
    expect(sync.getState().problem).toBe('upgradeRequired');
    // What is on the device still works.
    expect(sync.getState().hasSnapshot).toBe(true);
  });

  it('refuses a server that says there is more and gives the same cursor back', async () => {
    const { sync, server } = await loaded();
    server.pulls.push(pullOf('10', {}, true));
    await sync.syncNow();
    expect(sync.getState().problem).toBe('failed');
    expect(server.calls).toEqual(['pull 10']);
  });

  it("notes how far the device's clock is from the server's", async () => {
    const { sync, server } = await loaded();
    server.pulls.push({
      ...pullOf('10'),
      server_time: new Date(T0 + 7 * 60_000 + 300).toISOString(),
    });
    await sync.syncNow();
    expect(sync.getState().clockSkewMs).toBe(7 * 60_000);
  });

  it('reports an order it could not merge, and goes on', async () => {
    const { sync, server, local } = await loaded();
    await local.device.pair('B');
    const pos = local.actingAs(STAFF[0]);
    const mine = await pos.openOrder({ channel: 'counter' });
    await pos.addLine(mine.id, { menuItemId: id(3, 3) });
    // The server's copy cannot be merged with it: its split has no check at all.
    const broken = fromServer({ ...mine, checks: [] }) as Order;
    server.pulls.push(pullOf('11', { orders: [broken, serverOrder('A-0005')] }));
    await sync.syncNow();
    expect(sync.getState()).toMatchObject({ problem: null, unmerged: [mine.id] });
    expect((await local.read(q.openOrders())).map((order) => order.folio).sort()).toEqual([
      'A-0005',
      'B-0001',
    ]);
  });
});

describe('the timer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('pulls every few seconds while the app is in front and the server answers', async () => {
    const self = rig();
    self.server.snapshots.push(snapshotOf({ cursor: '10' }));
    self.server.quiet('10');
    const stop = self.sync.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(self.server.calls).toEqual(['snapshot', 'pull 10']);

    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(self.server.calls).toEqual(['snapshot', 'pull 10', 'pull 10', 'pull 10']);

    // In the background (the tablet's screen is off): it waits.
    Object.assign(document, { visibilityState: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(self.server.calls).toHaveLength(4);
    // Back in front: it asks at once.
    Object.assign(document, { visibilityState: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(100);
    expect(self.server.calls).toHaveLength(5);

    stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(self.server.calls).toHaveLength(5);
  });

  it('waits while the server does not answer, and asks the moment it is back', async () => {
    const self = rig();
    self.server.snapshots.push(snapshotOf({ cursor: '10' }));
    self.server.quiet('10');
    const stop = self.sync.start();
    await vi.advanceTimersByTimeAsync(100);
    const asked = self.server.calls.length;

    expect(syncStatus(self.sync.getState())).toBe('upToDate');
    self.connectivity.reportApi(false);
    // It says so at once: the device works from what it holds.
    expect(syncStatus(self.sync.getState())).toBe('offline');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(self.server.calls).toHaveLength(asked);

    self.connectivity.reportApi(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(self.server.calls).toHaveLength(asked + 1);
    expect(syncStatus(self.sync.getState())).toBe('upToDate');
    stop();
  });

  it('after a failure that is not the network, waits longer each time', async () => {
    const self = rig();
    self.server.snapshots.push(snapshotOf({ cursor: '10' }));
    self.server.pulls.push(pullOf('10'));
    const stop = self.sync.start();
    await vi.advanceTimersByTimeAsync(100);
    self.server.pulls.push(apiError('bad_response', 502), apiError('bad_response', 502));
    self.server.quiet('10');
    self.clock.now += 5000;
    await vi.advanceTimersByTimeAsync(5000); // fails: the next try is 10 s away
    expect(self.sync.getState().problem).toBe('failed');
    const asked = self.server.calls.length;
    self.clock.now += 5000;
    await vi.advanceTimersByTimeAsync(5000);
    expect(self.server.calls).toHaveLength(asked);
    self.clock.now += 5000;
    await vi.advanceTimersByTimeAsync(5000); // fails again: 20 s
    expect(self.server.calls).toHaveLength(asked + 1);
    self.clock.now += 20_000;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(self.sync.getState().problem).toBeNull();
    stop();
  });

  it('with a pusher, starts a cycle soon after a local change instead of waiting for the tick', async () => {
    const self = rig();
    self.server.snapshots.push(snapshotOf({ cursor: '10' }));
    self.server.quiet('10');
    const pushes = vi.fn(() => Promise.resolve(undefined));
    self.sync.setPusher({ run: pushes });
    const stop = self.sync.start();
    await vi.advanceTimersByTimeAsync(100);
    await self.local.device.pair('B');
    pushes.mockClear();

    const pos = self.local.actingAs(STAFF[0]);
    const order = await pos.openOrder({ channel: 'counter' });
    await pos.addLine(order.id, { menuItemId: id(3, 3) });
    await vi.advanceTimersByTimeAsync(300);
    expect(pushes).toHaveBeenCalledTimes(1);
    stop();
  });

  /** A push loop the test drives: what it answers, when it wants to try again. */
  function scriptedPusher() {
    const listeners = new Set<() => void>();
    const self = {
      outcome: 'empty' as PushOutcome,
      retryAt: null as number | null,
      woken: [] as string[],
      run: vi.fn(() => Promise.resolve(self.outcome)),
      wake(reason: string) {
        self.woken.push(reason);
      },
      getState: () => ({ retryAt: self.retryAt }),
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      /** The loop failed and says when it tries again. */
      waitUntil(at: number | null) {
        self.retryAt = at;
        for (const listener of listeners) listener();
      },
    };
    return self;
  }

  async function started() {
    const self = rig();
    self.server.snapshots.push(snapshotOf({ cursor: '10' }));
    self.server.quiet('10');
    const pusher = scriptedPusher();
    self.sync.setPusher(pusher);
    const stop = self.sync.start();
    await vi.advanceTimersByTimeAsync(100);
    pusher.run.mockClear();
    return { ...self, pusher, stop, pulls: () => self.server.calls.length };
  }

  it('pulls after a push that could not get through: the device still hears the others', async () => {
    const self = await started();
    self.pusher.outcome = 'waiting';
    const before = self.pulls();
    await self.sync.syncNow();
    expect(self.pusher.run).toHaveBeenCalledTimes(1);
    expect(self.pulls()).toBe(before + 1);
    expect(self.sync.getState().problem).toBeNull();
    self.stop();
  });

  it('comes straight back when the push loop has more than one run sends', async () => {
    const self = await started();
    self.pusher.run.mockResolvedValueOnce('more').mockResolvedValueOnce('more');
    await self.sync.syncNow();
    expect(self.pusher.run).toHaveBeenCalledTimes(3);
    self.stop();
  });

  it('is there at the moment the push loop wants to try again, and not before', async () => {
    const self = await started();
    Object.assign(document, { visibilityState: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(100);
    self.pusher.run.mockClear();

    // In the background nothing is asked every few seconds; a push that waits is another matter.
    self.pusher.waitUntil(self.clock.now + 12_000);
    self.clock.now += 11_000;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(self.pusher.run).not.toHaveBeenCalled();
    self.clock.now += 1100;
    await vi.advanceTimersByTimeAsync(1100);
    expect(self.pusher.run).toHaveBeenCalledTimes(1);
    self.stop();
  });

  it('sends at once when the app leaves the front, and wakes the loop when it comes back', async () => {
    const self = await started();
    Object.assign(document, { visibilityState: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(20);
    expect(self.pusher.run).toHaveBeenCalledTimes(1);
    expect(self.pusher.woken).toEqual([]);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(self.pusher.run).toHaveBeenCalledTimes(1);
    Object.assign(document, { visibilityState: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(20);
    expect(self.pusher.woken).toEqual(['foreground']);
    expect(self.pusher.run).toHaveBeenCalledTimes(2);
    self.stop();
  });

  it('wakes the push loop when the server answers again after a real absence', async () => {
    const self = await started();
    self.connectivity.reportApi(false);
    self.clock.now += 10_000;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(self.pusher.run).not.toHaveBeenCalled();
    self.connectivity.reportApi(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(self.pusher.woken).toEqual(['online']);
    expect(self.pusher.run).toHaveBeenCalledTimes(1);
    self.stop();
  });

  it('does not wake it for a server that dropped one request: that is no reason to hurry', async () => {
    const self = await started();
    // A push fails, the next small call answers: seen from here, the server blinked.
    for (let blink = 0; blink < 5; blink += 1) {
      self.connectivity.reportApi(false);
      self.clock.now += 2000;
      await vi.advanceTimersByTimeAsync(2000);
      self.connectivity.reportApi(true);
      await vi.advanceTimersByTimeAsync(20);
    }
    // The loop is run (it answers "waiting" by itself), and never told to drop its pause.
    expect(self.pusher.woken).toEqual([]);
    self.stop();
  });

  it('takes the snapshot the server asks for even when the push before it failed', async () => {
    const self = await started();
    self.pusher.outcome = 'waiting';
    await self.local.device.pair('B');
    const mine = await self.local.actingAs(STAFF[0]).openOrder({ channel: 'counter' });
    await vi.advanceTimersByTimeAsync(300);
    self.server.pulls.push({ ...pullOf('0'), reset_required: true });
    self.server.snapshots.push(snapshotOf({ cursor: '90' }));
    self.server.quiet('90');
    await self.sync.syncNow();

    expect(await self.local.incoming.cursor()).toBe('90');
    // What was never sent is still there, and still waiting.
    expect(await self.local.read(q.order(mine.id))).toEqual(mine);
    expect(await self.local.read(q.outbox())).toMatchObject({ waiting: 1 });
    expect(self.sync.getState().problem).toBeNull();
    self.stop();
  });
});
