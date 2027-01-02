import {
  type ApiClient,
  isApiError,
  type PosSnapshot,
  type PosStaff,
  type PullResponse,
} from '@tamal/api-client';
import {
  type Connectivity,
  type ConnectivityState,
  connectionStatus,
  serverDown,
} from '../connectivity/connectivity';
import type { LocalDb } from '../db/types';
import { unpairedBy } from '../device/sync';
import type { UnpairedReason } from '../device/tablet';
import { applyPull, applySnapshot, clearLocal, readCursor, readHeld } from './apply';
import { cashPushOnItsWay } from './cashOutbox';
import { localWrites } from './writes';
import { type OutboxCounts, pushOnItsWay, readOutbox } from './outbox';
import { type OutboxReport, outboxQuery, outboxReport } from './outboxReport';
import { type PushApi, pushOutbox, StalledPushError } from './push';
import { expireMarks } from './availability';
import { noteServerTime, onServerClock, resetServerClock } from './serverClock';
import { noteScreens, resetScreens, shownStation } from './stationScreens';

/**
 * Keeps the local database in step with the server (contract section 5, #142, #143): every
 * cycle first pushes what this device sold and the server has not confirmed (`push.ts`), then
 * takes the snapshot the first time and pulls, page after page, while the tablet is paired.
 *
 * One cycle at a time, so a push never runs beside a pull or a snapshot. It can be stopped
 * anywhere: each page is saved with its cursor in one transaction (`apply.ts`), and a push
 * whose answer was lost goes again under the same key (`outbox.ts`), so a cycle that was cut,
 * by a dead network or a killed app, costs nothing but asking again. Like connectivity, this is
 * a store outside React.
 */

/** The calls the engine makes, so tests can answer them without HTTP. */
export interface SyncApi extends PushApi {
  snapshot(locationId: string): Promise<PosSnapshot>;
  /**
   * #1927 (contract section 9): `outbox` is what this device has not sent yet, told on every
   * pull, so a manager on another tablet sees it at closing (and the QR checkout's gate reads it).
   */
  pull(
    locationId: string,
    cursor: string,
    limit: number,
    outbox?: OutboxReport,
  ): Promise<PullResponse>;
  /**
   * The server's clock as an answer of the current run said it (a snapshot's `generated_at`, a
   * page's `server_time`), for a QR hold it wrote (#908) and Caja's day (#1770). The engine calls
   * it only while the answer's run is still the current one (#1776): never after `forget()`.
   */
  noteServerTime?: (serverTime: string) => void;
  /** TM-2116: a page's `station_screens`, under the same rule as `noteServerTime`. */
  noteScreens?: (screens: PullResponse['station_screens'], serverTime: string) => void;
}

/** The app's client, with the tablet's device token, as the engine calls it. */
export function syncApiOf(api: ApiClient, deviceId: string): SyncApi {
  return {
    deviceId,
    snapshot: (locationId) =>
      api.call('getPosSnapshot', { query: { location_id: locationId }, timeoutMs: 30_000 }),
    pull: (locationId, cursor, limit, outbox) => {
      // TM-2116: a device showing the Cocina screen names its station, so the server knows it.
      const screen = shownStation();
      return api.call('pullPosChanges', {
        query: {
          location_id: locationId,
          cursor,
          limit,
          ...outboxQuery(outbox),
          ...(screen === null ? {} : { screen_station_id: screen }),
        },
      });
    },
    noteServerTime: (serverTime) => {
      noteServerTime(serverTime);
    },
    noteScreens: (screens, serverTime) => {
      noteScreens(screens, serverTime);
    },
    push: (locationId, orders, key) =>
      api.call('pushPosChanges', {
        body: {
          device_id: deviceId,
          location_id: locationId,
          orders,
          sent_at: new Date().toISOString(),
        },
        idempotencyKey: key,
        timeoutMs: 30_000,
      }),
    pushSessions: (locationId, sessions, key) =>
      api.call('pushPosChanges', {
        body: {
          device_id: deviceId,
          location_id: locationId,
          pin_sessions: sessions,
          sent_at: new Date().toISOString(),
        },
        idempotencyKey: key,
        timeoutMs: 30_000,
      }),
    putAvailability: (itemId, body) =>
      api.call('setItemAvailability', { path: { menuItemId: itemId }, body, timeoutMs: 30_000 }),
    putTableMark: (tableId, body) =>
      api.call('setTableMark', { path: { tableId }, body, timeoutMs: 30_000 }),
    putFactura: (requestId, body) =>
      api.call('putFacturaRequest', { path: { id: requestId }, body, timeoutMs: 30_000 }),
    pushCash: (locationId, docs, key) =>
      api.call('pushPosChanges', {
        body: {
          device_id: deviceId,
          location_id: locationId,
          shifts: docs.shifts,
          cash_movements: docs.cashMovements,
          sent_at: new Date().toISOString(),
        },
        idempotencyKey: key,
        timeoutMs: 30_000,
      }),
  };
}

/** Whose data to sync, and what to do when the server says the tablet is no longer paired. */
/**
 * #1764 ("personal-al-momento"): what a download (`all`) or a pull (by id) said about the staff,
 * PIN verifiers included, with the server's time of the answer. The local database keeps the
 * people without their verifiers (`apply.ts`); the tablet's own list, which the lock screen and
 * the PIN sheets read, takes this.
 */
export type StaffChange =
  { all: PosStaff[]; at: string } | { upserts: PosStaff[]; deletedIds: string[]; at: string };

export interface SyncRun {
  api: SyncApi;
  locationId: string;
  onUnpaired: (reason: UnpairedReason) => void;
  /** #1764: told each staff change as it is applied. A failure is not the sync's. */
  onStaff?: (change: StaffChange) => Promise<void>;
  /**
   * TM-2129: told once per cycle after a snapshot or a pull page brought menu items or modifier
   * groups, so unsent lines take the new prices. A failure is not the sync's, and the cycle does
   * not wait for it: it waits behind the order commands and the printer, which must never hold
   * up the push and pull.
   */
  onMenu?: () => Promise<void>;
}

export type SyncProblem =
  /** No network, or the server does not answer. It tries again by itself. */
  | 'unreachable'
  /** The server does not know this device any more. */
  | 'unauthenticated'
  /** The app is older than the server accepts. Selling offline goes on. */
  | 'upgradeRequired'
  /** Anything else: a bug here or there. It tries again, with a growing pause. */
  | 'failed';

export interface SyncState {
  /** False: there is nothing to sync for (not paired). */
  active: boolean;
  phase: 'idle' | 'snapshot' | 'pulling';
  /** True once the device holds its location's snapshot. Null: not looked yet. */
  hasSnapshot: boolean | null;
  problem: SyncProblem | null;
  /** When the last cycle ended well, by the device's clock (milliseconds). */
  lastSyncedAt: number | null;
  /** Goes up every time the local data changed: screens read again. */
  changes: number;
  /**
   * The last `forget` could not empty what the browser keeps on this device (this tab holds the
   * database only in memory, another tab owns the file): the data stays there (#695).
   */
  leftover: boolean;
  outbox: OutboxState;
}

/** What this device sold and the server has not confirmed, and how its push goes. */
export interface OutboxState extends OutboxCounts {
  /** Why the last push did not get through. Null: it did, or nothing waited. */
  problem: SyncProblem | null;
  /** When the push is tried again (device clock). Null: at the next cycle. */
  retryAt: number | null;
  /**
   * Orders the last push had refused for this device or location: a pairing problem to show as a
   * warning even when other orders got through. Zero: none.
   */
  misplaced: number;
}

const NO_OUTBOX: OutboxState = {
  misplaced: 0,
  waiting: 0,
  refused: 0,
  elsewhere: 0,
  cashWaiting: 0,
  cashRefused: 0,
  cashElsewhere: 0,
  oldestQueuedAt: null,
  problem: null,
  retryAt: null,
};

export interface SyncEngine {
  getState: () => SyncState;
  subscribe: (listener: () => void) => () => void;
  /** Starts syncing for this tablet: a timer, the network coming back, the app in front. */
  start: (run: SyncRun) => () => void;
  /** Runs a cycle now, or one more after the one running. Resolves when it is done. */
  syncNow: () => Promise<void>;
  /**
   * The tablet left its location: stop, let a cycle in flight end, and empty the database but
   * for the sales the server has not confirmed. Resolves with how many orders stayed (also in
   * `outbox`), so the screen can say so.
   */
  forget: () => Promise<number>;
}

export interface SyncOptions {
  db: () => Promise<LocalDb>;
  connectivity: Pick<Connectivity, 'getState' | 'subscribe'>;
  /** How often to ask the server while the app is in front. Default: 5 seconds. */
  pollMs?: number;
  now?: () => number;
}

const POLL_MS = 5000;
/** Changes per page: small enough for a phone's bridge, large enough to catch up fast. */
const PAGE_SIZE = 100;
/** Cycles a snapshot asked for may wait for an unanswered push; then it is taken anyway. */
const MOST_SNAPSHOT_DEFERRALS = 5;
const MAX_PAUSE_MS = 60_000;
/** A push the server failed waits 2 s, 4 s, 8 s... up to 2 minutes; a `Retry-After` up to 10. */
const PUSH_PAUSE_MS = 2000;
const MAX_PUSH_PAUSE_MS = 120_000;
const MAX_RETRY_AFTER_MS = 600_000;

/** An order a push could not settle: how many times in a row, until when, refused or not. */
interface StuckOrder {
  tries: number;
  until: number;
  misplaced: boolean;
}

function retryAfterMs(error: unknown): number | null {
  if (!isApiError(error) || error.retryAfterSeconds === null) return null;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, error.retryAfterSeconds * 1000));
}

/** #1764: the staff change goes to the run's tablet list; a list that fails to save waits. */
async function tellStaff(
  run: SyncRun,
  change: StaffChange,
  stillMine: () => boolean,
): Promise<void> {
  if (run.onStaff === undefined || !stillMine()) return;
  try {
    await run.onStaff(change);
  } catch {
    // The next download (every 5 minutes, or "Actualizar") brings the whole list again.
  }
}

function problemOf(error: unknown): SyncProblem {
  if (!isApiError(error)) return 'failed';
  if (serverDown(error)) return 'unreachable';
  if (error.code === 'unauthenticated') return 'unauthenticated';
  if (error.code === 'upgrade_required') return 'upgradeRequired';
  return 'failed';
}

const offline = (state: ConnectivityState): boolean => connectionStatus(state) === 'offline';
/**
 * No network, or the last call could not reach the server (TM-1563): `navigator.onLine` says
 * "online" on a Wi-Fi with no internet, so a failed call counts as much as the device's word.
 */
const cutOff = (state: ConnectivityState): boolean => connectionStatus(state) !== 'online';

export function createSyncEngine(options: SyncOptions): SyncEngine {
  const { connectivity } = options;
  const now = options.now ?? Date.now;
  const pollMs = options.pollMs ?? POLL_MS;
  const listeners = new Set<() => void>();
  let state: SyncState = {
    active: false,
    phase: 'idle',
    hasSnapshot: null,
    problem: null,
    lastSyncedAt: null,
    changes: 0,
    leftover: false,
    outbox: NO_OUTBOX,
  };
  let current: SyncRun | null = null;
  /** Server failures of the push in a row, and when it may try again. A dead network is neither. */
  let pushFailures = 0;
  let pushNotBefore = 0;
  /**
   * Orders a cycle that got others through could not settle: each waits its own pause, longer
   * each time, so it is not sent again every cycle.
   */
  let stuckOrders = new Map<string, StuckOrder>();
  /** Goes up when a run stops: a cycle of an older run writes nothing more. */
  let generation = 0;
  let running: Promise<void> | null = null;
  /** `forget` emptying the database: cycles wait for it. */
  let clearing: Promise<unknown> | null = null;
  let again = false;
  let failures = 0;
  /** Cycles in a row a snapshot asked for was put off for a push on its way (#735). */
  let snapshotDeferrals = 0;
  let notBefore = 0;

  function set(patch: Partial<SyncState>): void {
    const next = { ...state, ...patch };
    const keys = Object.keys(next) as (keyof SyncState)[];
    if (keys.every((key) => next[key] === state[key])) return;
    state = next;
    for (const listener of [...listeners]) listener();
  }

  const changed = () => {
    set({ changes: state.changes + 1 });
  };

  function setOutbox(patch: Partial<OutboxState>): void {
    const next = { ...state.outbox, ...patch };
    const keys = Object.keys(next) as (keyof OutboxState)[];
    if (keys.every((key) => next[key] === state.outbox[key])) return;
    set({ outbox: next });
  }

  async function countOutbox(
    db: LocalDb,
    locationId: string | null,
    stillMine: () => boolean = () => true,
  ): Promise<number> {
    const counts = await readOutbox(db, locationId);
    // TM-1568: a cycle of a run that stopped meanwhile writes nothing more.
    if (!stillMine()) return 0;
    setOutbox(counts);
    return (
      counts.waiting +
      counts.refused +
      counts.elsewhere +
      counts.cashWaiting +
      counts.cashRefused +
      counts.cashElsewhere
    );
  }

  /** Keeps the pauses still running and gives each order the cycle left stuck a longer one. */
  function pauseStuck(
    stuck: readonly string[],
    misplacedIds: readonly string[],
  ): Map<string, StuckOrder> {
    // An order whose pause ended keeps its tries too: a cycle that never settled it (a failed
    // later push) must not restart its backoff. `pushStep` drops them once nothing waits (#724).
    const next = new Map<string, StuckOrder>(stuckOrders);
    for (const id of stuck) {
      const tries = (stuckOrders.get(id)?.tries ?? 0) + 1;
      const wait = Math.min(MAX_PUSH_PAUSE_MS, PUSH_PAUSE_MS * 2 ** (tries - 1));
      next.set(id, { tries, until: now() + wait, misplaced: misplacedIds.includes(id) });
    }
    stuckOrders = next;
    return next;
  }

  /** How many of the paused orders were refused for the pairing. */
  function keptMisplaced(paused: ReadonlySet<string>): number {
    return [...paused].filter((id) => stuckOrders.get(id)?.misplaced === true).length;
  }

  /**
   * Pushes what waits, unless a server failure asked for a pause. A dead network ends the cycle
   * (the pull would fail too) and costs no try: the push goes again as soon as the network is
   * back, under the same key. Any other failure waits longer each time, or as long as the
   * server's `Retry-After`, and lets the pull go on: the menu keeps arriving meanwhile.
   */
  async function pushStep(db: LocalDb, run: SyncRun, stillMine: () => boolean): Promise<void> {
    if (now() < pushNotBefore) return;
    const tally: { misplaced: number; stuck?: string[]; misplacedIds?: string[] } = {
      misplaced: 0,
    };
    const paused = new Set<string>();
    for (const [id, each] of stuckOrders) if (each.until > now()) paused.add(id);
    try {
      const cycle = await pushOutbox(db, run.api, run.locationId, now, () => !stillMine(), {
        paused,
        tally,
      });
      // Stopped between two pushes: what it did not try says nothing about the server.
      if (!stillMine()) return;
      pushFailures = 0;
      pushNotBefore = 0;
      pauseStuck(cycle.stuck, cycle.misplacedIds);
      // Orders refused for this device or location stay waiting while others got through: a
      // pairing problem that the clean look of the push would hide. The paused ones count too.
      setOutbox({
        problem: null,
        retryAt: null,
        misplaced: cycle.misplaced + keptMisplaced(paused),
      });
    } catch (error) {
      if (unpairedBy(error) !== null) throw error;
      // An old run's failure must not write over what `start` or `forget` reset.
      if (!stillMine()) return;
      const problem = problemOf(error);
      const asked = retryAfterMs(error);
      if (problem === 'unreachable') {
        pushNotBefore = asked === null ? 0 : now() + asked;
        setOutbox({ problem, retryAt: asked === null ? null : pushNotBefore });
        throw error;
      }
      // A failure of the cash push alone ends the cycle after the orders went: the orders it
      // could not settle keep their own pause all the same (#718).
      if (!(error instanceof StalledPushError) && (tally.stuck?.length ?? 0) > 0) {
        pauseStuck(tally.stuck ?? [], tally.misplacedIds ?? []);
      }
      // The paused orders refused for the pairing still count, as on a clean cycle (#724).
      const kept = keptMisplaced(paused);
      pushFailures += 1;
      pushNotBefore =
        now() + (asked ?? Math.min(MAX_PUSH_PAUSE_MS, PUSH_PAUSE_MS * 2 ** (pushFailures - 1)));
      setOutbox({
        problem,
        retryAt: pushNotBefore,
        ...(error instanceof StalledPushError
          ? { misplaced: error.misplaced + kept }
          : tally.misplaced > 0
            ? { misplaced: tally.misplaced + kept }
            : {}),
      });
    } finally {
      await countOutbox(db, run.locationId);
      // An order that left the queue (confirmed or refused) forgets its tries: a later edit
      // starts again at the first pause.
      if (stuckOrders.size > 0) {
        const waiting = new Set(
          (await db.query(`SELECT order_id FROM order_pending WHERE refused IS NULL`)).map((row) =>
            String(row.order_id),
          ),
        );
        if (stillMine()) {
          for (const id of [...stuckOrders.keys()]) if (!waiting.has(id)) stuckOrders.delete(id);
        }
      }
    }
  }

  async function cycle(): Promise<void> {
    const run = current;
    const mine = generation;
    const stillMine = () => mine === generation;
    // The tablet left its last location: nothing is read or written until every emptying asked
    // before now is done (`clearing` is the last of a chain). One asked later bumps `generation`
    // and this cycle ends without writing: it never waits on it, so it never waits on a `forget`
    // that waits on this cycle's loop (#675).
    if (clearing !== null) {
      await clearing.catch(() => undefined);
      if (!stillMine()) return;
    }
    if (run === null) {
      set({ active: false, phase: 'idle', problem: null });
      return;
    }
    set({ active: true });
    try {
      const db = await options.db();
      const held = await readHeld(db);
      const hasSnapshot = held !== null && held.locationId === run.locationId;
      set({ hasSnapshot });
      // #1728: a mark "Por hoy" ends at the business day's start on the server's clock, with or
      // without network (a failure here never stops the cycle).
      if (hasSnapshot) await expireMarks(db, onServerClock(now())).catch(() => 0);
      if (offline(connectivity.getState())) {
        // The device says there is no network: do not ask. What is on the device is enough.
        // TM-1568: an app too old, or a session the server ended, keeps its own word, as the
        // connectivity listener does: neither ends with the outage.
        await countOutbox(db, run.locationId, stillMine);
        if (!stillMine()) return;
        const keeps = state.problem === 'upgradeRequired' || state.problem === 'unauthenticated';
        set({ phase: 'idle', problem: keeps ? state.problem : 'unreachable' });
        return;
      }
      // What this device sold goes first: a snapshot or a pull never has to wait on it.
      await pushStep(db, run, stillMine);
      if (!stillMine()) return;
      // Read again: a confirmed push may have sent the cursor back, or asked for a snapshot (#720).
      let cursor = hasSnapshot ? await readCursor(db) : null;
      let snapshots = 0;
      // The put-off ran out: the count starts again only once this snapshot is taken, so one that
      // fails is tried again next cycle, not five cycles later (#793).
      let forcedSnapshot = false;
      // TM-2129: whether this cycle brought a menu (a snapshot, or a page with items or groups)
      let menuArrived = false;
      const takeSnapshot = async () => {
        set({ phase: 'snapshot' });
        const snapshot = await run.api.snapshot(run.locationId);
        if (!stillMine()) return null;
        // #1776: after a reload the snapshot is the first answer: Caja is on the server's clock
        // from it, not from the first pull page. `generated_at` is when the server began it, so
        // a slow snapshot sets the estimate early by its build time until the pull right after
        // (display only)
        run.api.noteServerTime?.(snapshot.generated_at);
        await applySnapshot(db, snapshot);
        menuArrived = true;
        await tellStaff(run, { all: snapshot.staff, at: snapshot.generated_at }, stillMine);
        changed();
        set({ hasSnapshot: true });
        return snapshot.cursor;
      };
      if (hasSnapshot && cursor === null) {
        // A confirmed push asked for a snapshot (`snapshot_due`). While a push is still on its
        // way (its answers keep getting lost), the snapshot would mark that batch's orders or
        // shifts `skipped_in_flight` each cycle: it waits for a cycle with none (#735, #793).
        // The pull goes on from the cursor the device holds, so the floor stays fresh meanwhile.
        // A push that keeps failing for good (a `422`, a `500` that stored nothing) keeps its
        // batch too: after MOST_SNAPSHOT_DEFERRALS cycles the snapshot comes anyway.
        if (
          snapshotDeferrals < MOST_SNAPSHOT_DEFERRALS &&
          ((await pushOnItsWay(db, run.locationId)) || (await cashPushOnItsWay(db, run.locationId)))
        ) {
          snapshotDeferrals += 1;
          cursor = await readCursor(db, true);
        } else {
          forcedSnapshot = true;
          // It counts as this cycle's snapshot: a reset right after it is not answered with another.
          snapshots += 1;
        }
      } else {
        snapshotDeferrals = 0;
      }
      cursor ??= await takeSnapshot();
      if (forcedSnapshot && cursor !== null) snapshotDeferrals = 0;
      while (cursor !== null) {
        set({ phase: 'pulling' });
        // #1927: read for each page, after this cycle's push: a sale made while a long pull runs
        // is told at once (the QR checkout's gate reads it too)
        const report = outboxReport(await readOutbox(db, run.locationId));
        const page = await run.api.pull(run.locationId, cursor, PAGE_SIZE, report);
        // #1776: a page of a run `forget()` ended sets no clock: the reset stays
        if (!stillMine()) return;
        run.api.noteServerTime?.(page.server_time);
        // TM-2116: which Cocina screens the server saw, and when (its clock).
        run.api.noteScreens?.(page.station_screens, page.server_time);
        if (page.reset_required === true) {
          // The cursor is too old: take a snapshot and pull from its cursor (contract 5).
          if (snapshots > 0) throw new Error('The server asks for a snapshot right after one.');
          snapshots += 1;
          // A sale made while this cycle pulled goes before the snapshot too.
          await pushStep(db, run, stillMine);
          if (!stillMine()) return;
          cursor = await takeSnapshot();
          continue;
        }
        await applyPull(db, page);
        const { menu_items: items, modifier_groups: groups } = page.changes;
        if (
          (items?.upserts?.length ?? 0) > 0 ||
          (items?.deleted_ids?.length ?? 0) > 0 ||
          (groups?.upserts?.length ?? 0) > 0
        ) {
          menuArrived = true;
        }
        const staff = page.changes.staff;
        if ((staff?.upserts?.length ?? 0) > 0 || (staff?.deleted_ids?.length ?? 0) > 0) {
          const [upserts, deletedIds] = [staff?.upserts ?? [], staff?.deleted_ids ?? []];
          await tellStaff(run, { upserts, deletedIds, at: page.server_time }, stillMine);
        }
        if (Object.keys(page.changes).length > 0) changed();
        if (!page.has_more) break;
        if (page.cursor === cursor) {
          throw new Error('The server says there is more and gives the same cursor back.');
        }
        cursor = page.cursor;
      }
      if (!stillMine()) return;
      // #1728: what the pull just wrote (or a mark that waits) may already have ended.
      await expireMarks(db, onServerClock(now())).catch(() => 0);
      // TM-2129: the new prices reach the unsent lines now; their versions go up next cycle.
      if (menuArrived && run.onMenu !== undefined) void run.onMenu().catch(() => undefined);
      failures = 0;
      notBefore = 0;
      // TM-1563: the network went while the last answer was on its way. No cycle runs offline,
      // so this one keeps the word the connectivity listener set, or the chip says "Al día" for
      // the whole outage.
      set({
        phase: 'idle',
        problem: offline(connectivity.getState()) ? 'unreachable' : null,
        lastSyncedAt: now(),
      });
    } catch (error) {
      if (!stillMine()) return;
      const reason = unpairedBy(error);
      if (reason !== null) {
        current = null;
        generation += 1;
        set({ active: false, phase: 'idle', problem: null });
        run.onUnpaired(reason);
        return;
      }
      const problem = problemOf(error);
      failures += 1;
      // The network coming back wakes the engine by itself; anything else waits longer each time.
      notBefore =
        problem === 'unreachable' ? 0 : now() + Math.min(MAX_PAUSE_MS, pollMs * 2 ** failures);
      set({ phase: 'idle', problem });
    }
  }

  function syncNow(): Promise<void> {
    if (running !== null) {
      again = true;
      // The loop running may be an older run's that ends without the cycle asked for here
      // (un-paired, paired again): that cycle is in the loop its `finally` starts, so wait for
      // that one too (#675). Cycles never await this, so it cannot hold up a `forget`.
      return running.then(() => running ?? undefined);
    }
    const askedAgain = (): boolean => again;
    const loop = generation;
    running = (async () => {
      do {
        again = false;
        await cycle();
        // A run that stopped (un-paired, paired again) ends its loop here: `forget` waits for
        // this loop only, never for the next pairing's cycles.
      } while (askedAgain() && loop === generation);
    })().finally(() => {
      running = null;
      // Asked again for the run that started meanwhile: its own loop.
      if (again && current !== null) {
        again = false;
        void syncNow();
      }
    });
    return running;
  }

  /** A cycle, if this is a good moment for one. */
  function tick(): void {
    if (current === null) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (now() < notBefore || offline(connectivity.getState())) return;
    void syncNow();
  }

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    syncNow,

    start(run) {
      current = run;
      generation += 1;
      failures = 0;
      notBefore = 0;
      pushFailures = 0;
      pushNotBefore = 0;
      stuckOrders = new Map();
      setOutbox({ misplaced: 0 });
      set({ active: true });
      let wasOffline = offline(connectivity.getState());
      const stopConnectivity = connectivity.subscribe(() => {
        const link = connectivity.getState();
        const isOffline = offline(link);
        if (wasOffline && !isOffline) {
          notBefore = 0;
          tick();
        }
        wasOffline = isOffline;
        // TM-1563: the device lost its network, or a call could not reach the server. No cycle
        // runs with no network, so the screen is told now: it never reads "Al día" meanwhile,
        // nor a server failure no cycle will clear while offline. An app too old keeps its own
        // word (it does not end with the outage); the next cycle that gets through clears this.
        const keeps = state.problem === 'upgradeRequired' || state.problem === 'unauthenticated';
        if (cutOff(link) && current === run && state.active && !keeps) {
          set({ problem: 'unreachable' });
        }
      });
      const onVisible = () => {
        if (document.visibilityState === 'visible') tick();
      };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
      // A sale written while the device is offline (or a push is backing off) is counted at once:
      // the screen's "sin subir" and its day-old badge (#143) must not wait for a cycle.
      const stopWrites = localWrites.subscribe(() => {
        void (async () => {
          const db = await options.db();
          if (current === run) await countOutbox(db, run.locationId);
        })().catch(() => undefined);
      });
      const timer = setInterval(tick, pollMs);
      return () => {
        clearInterval(timer);
        stopWrites();
        stopConnectivity();
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisible);
        }
        if (current === run) {
          current = null;
          generation += 1;
          set({ active: false, phase: 'idle', problem: null });
        }
      };
    },

    async forget() {
      current = null;
      resetServerClock();
      resetScreens();
      generation += 1;
      const mine = generation;
      stuckOrders = new Map();
      // TODO: #1568 zero `waiting`/`cashWaiting` here: until `countOutbox` they are the old location's.
      setOutbox({ misplaced: 0 });
      // The cycle in flight belongs to the old run: it ends without writing more (`stillMine`)
      // and its loop stops there. A new pairing's cycles wait for the database to be empty.
      // An earlier `forget` still emptying goes first, so the last one asked is the last to
      // empty. No deadlock: `before` started before this call, so no cycle of it waits on
      // `work` (a cycle reads `clearing` once, when it starts), and an earlier `forget` waits
      // only on loops older still.
      // The sales the server has not confirmed stay (`clearLocal`): with no pairing they cannot
      // be pushed, and dropping them would lose money that changed hands (#143).
      const before = running;
      const prior = clearing;
      const work = (async () => {
        if (prior !== null) await prior.catch(() => undefined);
        if (before !== null) await before;
        const db = await options.db();
        await clearLocal(db);
        return db;
      })();
      clearing = work;
      let db: LocalDb;
      try {
        db = await work;
      } finally {
        if (clearing === work) clearing = null;
      }
      const kept = await countOutbox(db, null);
      // In memory while the browser keeps a file this tab could not open: the file stays (#695).
      // The last one asked says what is left: an earlier one finishing later never overrides it.
      if (clearing === null) set({ leftover: db.fileOutOfReach === true });
      // A new pairing may have started meanwhile: its run is not this one to end.
      if (mine === generation) {
        set({
          active: false,
          phase: 'idle',
          problem: null,
          hasSnapshot: false,
          lastSyncedAt: null,
        });
      }
      changed();
      return kept;
    },
  };
}

/** The one word the screen shows about the data on the device. */
export type SyncStatus =
  /** Not paired: nothing to sync. */
  | 'off'
  /** The first snapshot is on its way, or the device is catching up. */
  | 'syncing'
  /** In step with the server as of the last few seconds. */
  | 'upToDate'
  /** Working from what is on the device: no network, or no server. */
  | 'offline'
  /** The server accepts only a newer app (`426`): selling offline goes on until it is updated. */
  | 'update'
  /** Something went wrong that waiting will not fix by itself soon. */
  | 'attention'
  /**
   * TM-1568: the server refused an order or a cash movement of this device, or refused an order
   * for this device or location: nothing sends it from here, a manager must look.
   */
  | 'notUploaded';

export function syncStatus(state: SyncState): SyncStatus {
  if (!state.active) return 'off';
  // TM-1563: no network or no server wins over a cycle trying again: it stays "Sin internet"
  // until a cycle gets through, not a blink of "Sincronizando…" at every try.
  if (state.problem === 'unreachable') return 'offline';
  if (state.phase !== 'idle') return 'syncing';
  if (state.problem === 'upgradeRequired') return 'update';
  if (state.problem !== null) return 'attention';
  if (state.lastSyncedAt === null) return 'syncing';
  // "Al día" only with nothing of this location on its way (TM-1563): a sale the server has not
  // confirmed is "Sincronizando…" until it is, or says the push failed.
  const { outbox } = state;
  // TM-1568 (design 9, "No se pudo subir · avisa al gerente"): what the server refused stays on
  // the device and never goes up by itself, so it is neither "Al día" nor "Sincronizando…".
  // Another location's orders are not this one's to send: they do not count.
  if (outbox.refused + outbox.cashRefused + outbox.misplaced > 0) return 'notUploaded';
  if (outbox.waiting + outbox.cashWaiting === 0) return 'upToDate';
  // TODO: #1568 an order paused as stuck for no answer reads "Sincronizando…" however long it lasts.
  return outbox.problem !== null && outbox.problem !== 'unreachable' ? 'attention' : 'syncing';
}
