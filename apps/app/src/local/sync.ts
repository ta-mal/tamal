import { type ApiClient, isApiError } from '@tamal/api-client';
import { isPosError } from '@tamal/pos-documents';
import { type Connectivity, connectionStatus } from '../connectivity/connectivity';
import type { AppLifecycle } from '../platform/types';
import { type LocalStore, q, tags } from './index';
import type { PushOutcome, PushState, WakeReason } from './push';

/**
 * Keeps the local database in step with the server: the snapshot the first time, then the
 * pull, page after page, for as long as the app is open (contract section 5).
 *
 * One cycle at a time, and inside a cycle one thing at a time: push what waits (the loop of
 * `push.ts` plugs in with `setPusher`), then pull until the server has nothing more, from the
 * cursor the device already holds (a push gives none). Never both at once: a pull that was
 * asked before a push was confirmed would bring the order back as it was before the device's
 * own changes.
 *
 * A push that could not get through does not stop the pull: the device still learns what the
 * others did, and what it holds unsent is merged with what arrives, never replaced by it.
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
   * How to send what waits in the outbox (`push.ts`). Run at the start of every cycle and
   * before a snapshot the server asked for.
   */
  setPusher: (pusher: SyncPusher | null) => void;
}

/**
 * What the engine needs of the push loop. Only `run` is required, and it must not throw:
 * when the loop also says when it will try again (`getState`, `subscribe`) the engine comes
 * back at that moment, and it tells the loop (`wake`) when there is a reason to try now.
 */
export interface SyncPusher {
  run: () => Promise<PushOutcome | undefined>;
  wake?: (reason: WakeReason) => void;
  getState?: () => Pick<PushState, 'retryAt'>;
  subscribe?: (listener: () => void) => () => void;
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
  /**
   * When the app leaves the front and comes back (`platform.lifecycle`). Left out: the page's
   * own visibility.
   */
  lifecycle?: Pick<AppLifecycle, 'onChange'>;
  now?: () => number;
}

const POLL_MS = 5000;
/** Documents per page. Small enough for the bridge of a phone, large enough to catch up fast. */
const PAGE_SIZE = 100;
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
/** A local change waits this long for the next one before a push is started. */
const PUSH_SOON_MS = 250;
/** ...but never longer than this after the first of them, however fast they keep coming. */
const PUSH_LATEST_MS = 1000;
const MAX_PAUSE_MS = 60_000;
/**
 * A server that was away this long and answers again is news for the push loop. One that
 * dropped a request and answers the next is not: that is the loop's own failed push seen
 * from outside, and its own pause stands, or every failure would be retried at once.
 */
const REAL_ABSENCE_MS = 10_000;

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
  let pusher: SyncPusher | null = null;
  /** Set by `start`: looks at when the push loop wants to try again. */
  let watchPusher: () => void = () => undefined;
  let inFront = typeof document === 'undefined' || document.visibilityState !== 'hidden';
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
        // Or one this server never gave out (contract 5.5). Whether or not the push gets
        // through, the snapshot loses nothing: what waits here is merged with it, not replaced.
        if (snapshots > 0) throw new Error('The server asks for a snapshot right after one.');
        snapshots += 1;
        await pushWhatWaits();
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

  /** Runs the push loop. It reports its own trouble; the cycle goes on to the pull. */
  async function pushWhatWaits(): Promise<void> {
    if (pusher === null) return;
    set({ phase: 'pushing' });
    // More waits than one run sends: pull now, and come straight back.
    if ((await pusher.run()) === 'more') again = true;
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
      await pushWhatWaits();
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

  /**
   * A cycle, if this is a good moment for one. The regular question "anything new?" is only
   * asked while the app is in front. A change that waits to be sent does not care: it goes
   * as long as the system lets the app run (docs/tamal/06-local-data.md section 11).
   */
  function tick(why: 'poll' | 'push' = 'poll'): void {
    if (why === 'poll' && !inFront) return;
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
      pusher = next;
      watchPusher();
    },

    start() {
      let wasOnline = connectionStatus(connectivity.getState()) === 'online';
      let awaySince = wasOnline ? null : now();
      let hadNoNetwork = false;
      let soon: ReturnType<typeof setTimeout> | undefined;
      let soonSince: number | null = null;
      let retry: ReturnType<typeof setTimeout> | undefined;
      let unwatch: (() => void) | undefined;
      // The push loop says when it wants to try again; the engine is there at that moment.
      const planRetry = () => {
        clearTimeout(retry);
        const at = pusher?.getState?.().retryAt ?? null;
        if (at === null) return;
        retry = setTimeout(
          () => {
            tick('push');
          },
          Math.max(0, at - now()) + 20,
        );
      };
      watchPusher = () => {
        unwatch?.();
        unwatch = pusher?.subscribe?.(planRetry);
        planRetry();
      };
      watchPusher();
      const onLifecycle = (where: 'foreground' | 'background') => {
        inFront = where === 'foreground';
        if (inFront) {
          // Back in front: whatever pause the push loop was in, this is a moment to try.
          pusher?.wake?.('foreground');
          tick();
        } else if (pusher !== null) {
          // Leaving the front: the system may stop the app in a few seconds. Send now.
          clearTimeout(soon);
          tick('push');
        }
      };
      const stops = [
        connectivity.subscribe(() => {
          const status = connectionStatus(connectivity.getState());
          const online = status === 'online';
          if (!online && wasOnline) awaySince = now();
          if (status === 'offline') hadNoNetwork = true;
          // The server stopped answering between two cycles: say so now, not at the next one
          // (there is none while it does not answer).
          if (!online && state.active && state.phase === 'idle' && state.problem === null) {
            set({ problem: 'unreachable' });
          }
          if (online && !wasOnline) {
            notBefore = 0;
            // The device's own network came back, or the server after a real absence.
            if (hadNoNetwork || now() - (awaySince ?? now()) >= REAL_ABSENCE_MS) {
              pusher?.wake?.('online');
            }
            hadNoNetwork = false;
            awaySince = null;
            tick('push');
          }
          wasOnline = online;
        }),
        options.onContextChange?.(() => {
          notBefore = 0;
          pusher?.wake?.('session');
          void syncNow();
        }),
        // A change was saved: when there is a way to push, do not wait for the next tick.
        local.subscribe((changed) => {
          if (pusher === null || !changed.has(tags.outbox)) return;
          clearTimeout(soon);
          soonSince ??= now();
          const latest = soonSince + PUSH_LATEST_MS - now();
          soon = setTimeout(
            () => {
              soonSince = null;
              tick('push');
            },
            Math.max(0, Math.min(PUSH_SOON_MS, latest)),
          );
        }),
        (options.lifecycle ?? pageLifecycle).onChange(onLifecycle),
      ];
      const timer = setInterval(() => {
        tick();
      }, options.pollMs ?? POLL_MS);
      void syncNow();
      return () => {
        clearInterval(timer);
        clearTimeout(soon);
        clearTimeout(retry);
        unwatch?.();
        watchPusher = () => undefined;
        for (const stop of stops) stop?.();
      };
    },
  };
}

/** The page's own visibility, for a caller that gives no `lifecycle`. */
const pageLifecycle: Pick<AppLifecycle, 'onChange'> = {
  onChange(listener) {
    if (typeof document === 'undefined') return () => undefined;
    const onVisibility = () => {
      listener(document.visibilityState === 'hidden' ? 'background' : 'foreground');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  },
};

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
