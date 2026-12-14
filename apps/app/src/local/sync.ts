import { type ApiClient, isApiError, type PosSnapshot, type PullResponse } from '@tamal/api-client';
import {
  type Connectivity,
  type ConnectivityState,
  connectionStatus,
  serverDown,
} from '../connectivity/connectivity';
import type { LocalDb } from '../db/types';
import { unpairedBy } from '../device/sync';
import type { UnpairedReason } from '../device/tablet';
import { applyPull, applySnapshot, clearLocal, readHeld } from './apply';

/**
 * Keeps the local database in step with the server (contract section 5, #142): the snapshot
 * the first time, then the pull, page after page, for as long as the tablet is paired.
 *
 * One cycle at a time. It can be stopped anywhere: each page is saved with its cursor in one
 * transaction (`apply.ts`), so a cycle that was cut, by a dead network or a killed app, costs
 * nothing but asking for the same page again. Like connectivity, this is a store outside React.
 */
// TODO: #143 push the outbox before every pull (`setPusher`), never both at once.

/** The two calls the engine makes, so tests can answer them without HTTP. */
export interface SyncApi {
  snapshot(locationId: string): Promise<PosSnapshot>;
  pull(locationId: string, cursor: string, limit: number): Promise<PullResponse>;
}

/** The app's client, with the tablet's device token, as the engine calls it. */
export function syncApiOf(api: ApiClient): SyncApi {
  return {
    snapshot: (locationId) =>
      api.call('getPosSnapshot', { query: { location_id: locationId }, timeoutMs: 30_000 }),
    pull: (locationId, cursor, limit) =>
      api.call('pullPosChanges', { query: { location_id: locationId, cursor, limit } }),
  };
}

/** Whose data to sync, and what to do when the server says the tablet is no longer paired. */
export interface SyncRun {
  api: SyncApi;
  locationId: string;
  onUnpaired: (reason: UnpairedReason) => void;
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
}

export interface SyncEngine {
  getState: () => SyncState;
  subscribe: (listener: () => void) => () => void;
  /** Starts syncing for this tablet: a timer, the network coming back, the app in front. */
  start: (run: SyncRun) => () => void;
  /** Runs a cycle now, or one more after the one running. Resolves when it is done. */
  syncNow: () => Promise<void>;
  /** The tablet left its location: stop, let a cycle in flight end, and empty the database. */
  forget: () => Promise<void>;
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
const MAX_PAUSE_MS = 60_000;

function problemOf(error: unknown): SyncProblem {
  if (!isApiError(error)) return 'failed';
  if (serverDown(error)) return 'unreachable';
  if (error.code === 'unauthenticated') return 'unauthenticated';
  if (error.code === 'upgrade_required') return 'upgradeRequired';
  return 'failed';
}

const offline = (state: ConnectivityState): boolean => connectionStatus(state) === 'offline';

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
  };
  let current: SyncRun | null = null;
  /** Goes up when a run stops: a cycle of an older run writes nothing more. */
  let generation = 0;
  let running: Promise<void> | null = null;
  /** `forget` emptying the database: cycles wait for it. */
  let clearing: Promise<void> | null = null;
  let again = false;
  let failures = 0;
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
      if (offline(connectivity.getState())) {
        // The device says there is no network: do not ask. What is on the device is enough.
        set({ phase: 'idle', problem: 'unreachable' });
        return;
      }
      let cursor = hasSnapshot ? held.cursor : null;
      let snapshots = 0;
      const takeSnapshot = async () => {
        set({ phase: 'snapshot' });
        const snapshot = await run.api.snapshot(run.locationId);
        if (!stillMine()) return null;
        await applySnapshot(db, snapshot);
        changed();
        set({ hasSnapshot: true });
        return snapshot.cursor;
      };
      cursor ??= await takeSnapshot();
      while (cursor !== null) {
        set({ phase: 'pulling' });
        const page = await run.api.pull(run.locationId, cursor, PAGE_SIZE);
        if (!stillMine()) return;
        if (page.reset_required === true) {
          // The cursor is too old: take a snapshot and pull from its cursor (contract 5).
          if (snapshots > 0) throw new Error('The server asks for a snapshot right after one.');
          snapshots += 1;
          cursor = await takeSnapshot();
          continue;
        }
        await applyPull(db, page);
        if (Object.keys(page.changes).length > 0) changed();
        if (!page.has_more) break;
        if (page.cursor === cursor) {
          throw new Error('The server says there is more and gives the same cursor back.');
        }
        cursor = page.cursor;
      }
      if (!stillMine()) return;
      failures = 0;
      notBefore = 0;
      set({ phase: 'idle', problem: null, lastSyncedAt: now() });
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
      set({ active: true });
      let wasOffline = offline(connectivity.getState());
      const stopConnectivity = connectivity.subscribe(() => {
        const isOffline = offline(connectivity.getState());
        if (wasOffline && !isOffline) {
          notBefore = 0;
          tick();
        }
        wasOffline = isOffline;
      });
      const onVisible = () => {
        if (document.visibilityState === 'visible') tick();
      };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
      const timer = setInterval(tick, pollMs);
      return () => {
        clearInterval(timer);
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
      generation += 1;
      const mine = generation;
      // The cycle in flight belongs to the old run: it ends without writing more (`stillMine`)
      // and its loop stops there. A new pairing's cycles wait for the database to be empty.
      // An earlier `forget` still emptying goes first, so the last one asked is the last to
      // empty. No deadlock: `before` started before this call, so no cycle of it waits on
      // `work` (a cycle reads `clearing` once, when it starts), and an earlier `forget` waits
      // only on loops older still.
      const before = running;
      const prior = clearing;
      let outOfReach = false;
      const work = (async () => {
        if (prior !== null) await prior.catch(() => undefined);
        if (before !== null) await before;
        const db = await options.db();
        await clearLocal(db);
        // In memory while the browser keeps a file this tab could not open: the file stays (#695).
        outOfReach = db.fileOutOfReach === true;
      })();
      clearing = work;
      try {
        await work;
      } finally {
        if (clearing === work) clearing = null;
      }
      // The last one asked says what is left: an earlier one finishing later never overrides it.
      if (clearing === null) set({ leftover: outOfReach });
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
  | 'attention';

export function syncStatus(state: SyncState): SyncStatus {
  if (!state.active) return 'off';
  if (state.phase !== 'idle') return 'syncing';
  if (state.problem === 'unreachable') return 'offline';
  if (state.problem === 'upgradeRequired') return 'update';
  if (state.problem !== null) return 'attention';
  return state.lastSyncedAt === null ? 'syncing' : 'upToDate';
}
