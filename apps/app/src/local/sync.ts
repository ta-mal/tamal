import { type ApiClient, isApiError } from '@tamal/api-client';
import { isPosError } from '@tamal/pos-documents';
import { type Connectivity, connectionStatus } from '../connectivity/connectivity';
import { type LocalStore, q, tags } from './index';

/**
 * Keeps the local database in step with the server: the snapshot the first time, then the
 * pull, page after page, for as long as the app is open (contract section 5).
 *
 * One cycle at a time, and inside a cycle one thing at a time: push what waits (the loop of
 * #143 plugs in with `setPusher`), then pull until the server has nothing more. Never both at
 * once: a pull that was asked before a push was confirmed would bring the order back as it was
 * before the device's own changes.
 *
 * It can be stopped anywhere. Each page is saved with its cursor in one transaction
 * (`apply.ts`), so a cycle that was cut, by a dead network or a killed app, costs nothing but
 * asking for the same page again.
 *
 * Like the session and connectivity, this is a store outside React.
 */

/** Whose data to sync. Null: nobody (signed out, or a person who does not use the POS). */
export interface SyncContext {
  locationId: string;
}

export type SyncProblem =
  /** No network, or the server does not answer. It tries again by itself. */
  | 'unreachable'
  /** The server does not know this device or this person any more. */
  | 'unauthenticated'
  /** The app is older than the server accepts: update it. Selling offline goes on. */
  | 'upgradeRequired'
  /** The device holds changes of another location that were never sent. */
  | 'otherLocation'
  /** Anything else: a bug here or there. It tries again, with a growing pause. */
  | 'failed';

export interface SyncState {
  /** False: there is nobody to sync for. */
  active: boolean;
  phase: 'idle' | 'snapshot' | 'pushing' | 'pulling';
  /** True once the device holds a snapshot of its location: the POS can sell. Null: not looked yet. */
  hasSnapshot: boolean | null;
  /** When the last cycle finished well, by the device's clock (milliseconds). */
  lastSyncedAt: number | null;
  problem: SyncProblem | null;
  /** The server's clock minus the device's, to the second, at its last answer. */
  clockSkewMs: number | null;
  /** Orders the device could not merge with the server's version. They stay as they are. */
  unmerged: readonly string[];
}

export interface SyncEngine {
  getState: () => SyncState;
  subscribe: (listener: () => void) => () => void;
  /** Starts the timer and listens for the network, the session and the app coming back. */
  start: () => () => void;
  /** Runs a cycle now, or joins the one that is running. Resolves when the device is in step. */
  syncNow: () => Promise<void>;
  /** Takes a new snapshot in the next cycle, whatever the cursor says. */
  refreshSnapshot: () => Promise<void>;
  /**
   * How to send what waits in the outbox (#143). Called at the start of every cycle and before
   * a snapshot the server asked for. It throws what the API client throws when it cannot.
   */
  setPusher: (push: (() => Promise<void>) | null) => void;
}

export interface SyncOptions {
  api: ApiClient;
  local: LocalStore;
  connectivity: Connectivity;
  /** Whose data to sync right now. Read at the start of every cycle. */
  context: () => SyncContext | null;
  /** Tells the engine the answer of `context` may have changed (someone signed in or out). */
  onContextChange?: (listener: () => void) => () => void;
  /** How often to ask the server while the app is in front. Default: 5 seconds. */
  pollMs?: number;
  now?: () => number;
}

const POLL_MS = 5000;
/** Documents per page. Small enough for the bridge of a phone, large enough to catch up fast. */
const PAGE_SIZE = 100;
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
/** A local change waits this long for the next one before a push is started. */
const PUSH_SOON_MS = 250;
const MAX_PAUSE_MS = 60_000;

function problemOf(error: unknown): SyncProblem {
  if (isPosError(error) && error.code === 'device_not_ready') return 'otherLocation';
  if (!isApiError(error)) return 'failed';
  if (error.unreachable) return 'unreachable';
  if (error.code === 'unauthenticated') return 'unauthenticated';
  if (error.code === 'upgrade_required') return 'upgradeRequired';
  return 'failed';
}

export function createSyncEngine(options: SyncOptions): SyncEngine {
  const { api, local, connectivity } = options;
  const now = options.now ?? Date.now;
  const listeners = new Set<() => void>();
  let state: SyncState = {
    active: false,
    phase: 'idle',
    hasSnapshot: null,
    lastSyncedAt: null,
    problem: null,
    clockSkewMs: null,
    unmerged: [],
  };
  let running: Promise<void> | null = null;
  let again = false;
  let push: (() => Promise<void>) | null = null;
  let wantSnapshot = false;
  let failures = 0;
  let notBefore = 0;
  let prunedAt = 0;

  function set(patch: Partial<SyncState>): void {
    const next = { ...state, ...patch };
    const same = (Object.keys(next) as (keyof SyncState)[]).every(
      (key) => next[key] === state[key],
    );
    if (same) return;
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function noteClock(serverTime: string): void {
    const skew = Date.parse(serverTime) - now();
    if (Number.isFinite(skew)) set({ clockSkewMs: Math.round(skew / 1000) * 1000 });
  }

  async function takeSnapshot(context: SyncContext): Promise<void> {
    set({ phase: 'snapshot' });
    const snapshot = await api.call('getPosSnapshot', {
      query: { location_id: context.locationId },
      timeoutMs: 30_000,
    });
    noteClock(snapshot.generated_at);
    await local.incoming.snapshot(snapshot);
    wantSnapshot = false;
    set({ hasSnapshot: true });
  }

  async function pullEverything(context: SyncContext): Promise<void> {
    let snapshots = 0;
    for (;;) {
      set({ phase: 'pulling' });
      const cursor = await local.incoming.cursor();
      if (cursor === null) throw new Error('The device has a snapshot and no cursor.');
      const page = await api.call('pullPosChanges', {
        query: { location_id: context.locationId, cursor, limit: PAGE_SIZE },
      });
      noteClock(page.server_time);
      if (page.reset_required === true) {
        // The cursor is too old. "Push your outbox, then take a snapshot" (contract 5).
        if (snapshots > 0) throw new Error('The server asks for a snapshot right after one.');
        snapshots += 1;
        if (push !== null) await push();
        await takeSnapshot(context);
        continue;
      }
      const report = await local.incoming.pull(page);
      if (report.failed.length > 0) {
        set({ unmerged: [...new Set([...state.unmerged, ...report.failed])] });
      }
      if (!page.has_more) return;
      if (page.cursor === cursor) {
        throw new Error('The server says there is more and gives the same cursor back.');
      }
    }
  }

  async function cycle(): Promise<void> {
    const context = options.context();
    if (context === null) {
      set({ active: false, phase: 'idle', problem: null, hasSnapshot: null });
      return;
    }
    set({ active: true });
    try {
      const status = await local.read(q.status());
      const held = status.snapshotAt !== null && status.location?.id === context.locationId;
      set({ hasSnapshot: held });
      if (connectionStatus(connectivity.getState()) === 'offline') {
        // The device says there is no network: do not ask. What is on the device is enough.
        set({ phase: 'idle', problem: 'unreachable' });
        return;
      }
      if (!held || wantSnapshot) await takeSnapshot(context);
      if (push !== null) {
        set({ phase: 'pushing' });
        await push();
      }
      await pullEverything(context);
      failures = 0;
      notBefore = 0;
      set({ phase: 'idle', problem: null, lastSyncedAt: now() });
      if (now() - prunedAt > PRUNE_EVERY_MS) {
        prunedAt = now();
        await local.prune().catch(() => undefined); // housekeeping never fails a sync
      }
    } catch (error) {
      const problem = problemOf(error);
      failures += 1;
      // The network coming back wakes the engine by itself; anything else waits longer each time.
      notBefore =
        problem === 'unreachable'
          ? 0
          : now() + Math.min(MAX_PAUSE_MS, (options.pollMs ?? POLL_MS) * 2 ** failures);
      set({ phase: 'idle', problem });
    }
  }

  function syncNow(): Promise<void> {
    if (running !== null) {
      again = true;
      return running;
    }
    // Read through a function: someone may have asked again while the cycle was running.
    const askedAgain = (): boolean => again;
    running = (async () => {
      do {
        again = false;
        await cycle();
      } while (askedAgain());
    })().finally(() => {
      running = null;
    });
    return running;
  }

  /** A cycle, if this is a good moment for one. */
  function tick(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (now() < notBefore) return;
    // While the server does not answer, connectivity retries by itself and wakes this up.
    if (state.hasSnapshot !== null && connectionStatus(connectivity.getState()) !== 'online') {
      return;
    }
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

    refreshSnapshot() {
      wantSnapshot = true;
      notBefore = 0;
      return syncNow();
    },

    setPusher(next) {
      push = next;
    },

    start() {
      let wasOnline = connectionStatus(connectivity.getState()) === 'online';
      let soon: ReturnType<typeof setTimeout> | undefined;
      const stops = [
        connectivity.subscribe(() => {
          const online = connectionStatus(connectivity.getState()) === 'online';
          // The server stopped answering between two cycles: say so now, not at the next one
          // (there is none while it does not answer).
          if (!online && state.active && state.phase === 'idle' && state.problem === null) {
            set({ problem: 'unreachable' });
          }
          if (online && !wasOnline) {
            notBefore = 0;
            tick();
          }
          wasOnline = online;
        }),
        options.onContextChange?.(() => {
          notBefore = 0;
          void syncNow();
        }),
        // A change was saved: when there is a way to push, do not wait for the next tick.
        local.subscribe((changed) => {
          if (push === null || !changed.has(tags.outbox)) return;
          clearTimeout(soon);
          soon = setTimeout(tick, PUSH_SOON_MS);
        }),
      ];
      const onVisible = () => {
        if (document.visibilityState === 'visible') tick();
      };
      document.addEventListener('visibilitychange', onVisible);
      const timer = setInterval(tick, options.pollMs ?? POLL_MS);
      void syncNow();
      return () => {
        clearInterval(timer);
        clearTimeout(soon);
        document.removeEventListener('visibilitychange', onVisible);
        for (const stop of stops) stop?.();
      };
    },
  };
}

/** The one word a screen needs about the data on the device. */
export type SyncStatus =
  /** Nobody is using the POS data here. */
  | 'off'
  /** Nothing on the device yet and no way to get it: the POS cannot open. */
  | 'noData'
  /** The first snapshot is on its way, or the device is catching up. */
  | 'syncing'
  /** In step with the server as of the last few seconds. */
  | 'upToDate'
  /** Working from what is on the device: no network, or no server. */
  | 'offline'
  /** Something a person must do: update the app, pair the device again. */
  | 'attention';

export function syncStatus(state: SyncState): SyncStatus {
  if (!state.active) return 'off';
  if (state.phase === 'snapshot') return 'syncing';
  if (state.problem === 'unreachable') return state.hasSnapshot === true ? 'offline' : 'noData';
  if (state.problem !== null) return 'attention';
  if (state.phase !== 'idle' || state.lastSyncedAt === null) return 'syncing';
  return 'upToDate';
}
