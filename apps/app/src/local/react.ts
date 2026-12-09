import {
  type QueryClient,
  queryOptions,
  replaceEqualDeep,
  useQuery,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useServices } from '../app/services';
import { useConnectionStatus } from '../connectivity/useConnectivity';
import { useSessionState } from '../session/useSession';
import { deepFreeze, tags } from './core';
import { type LocalStore, type PosCommands, q, type Query } from './index';
import { type OutboxStatus, outboxStatus, type PushState } from './push';
import { type SyncState, type SyncStatus, syncStatus } from './sync';

/**
 * How a screen uses the local database.
 *
 *   function OrderScreen({ orderId }: { orderId: string }) {
 *     const order = useLocal(q.order(orderId));      // live: a pull or another screen updates it
 *     const pos = usePos();                          // the commands, as the person signed in
 *     if (order.isPending) return <LoadingState />;
 *     if (order.data == null) return <EmptyState ... />;
 *     return <Lines order={order.data} onVoid={(line) => pos.voidLine(orderId, line.id, why)} />;
 *   }
 *
 * `useLocal` is TanStack Query reading SQLite instead of the network: the same cache, the same
 * result object (`data`, `isPending`, `error`), one read shared by every component that asks
 * the same question. It never goes back to "pending" once it has data: when a change touches
 * what the query depends on, it reads again in the background and swaps the data in. What did
 * not change keeps its identity, so a list of forty orders redraws the one that changed.
 */

const LOCAL = 'local';

export function localQuery<T>(local: LocalStore, query: Query<T>) {
  return queryOptions({
    queryKey: [LOCAL, ...query.key] as const,
    queryFn: () => local.read(query),
    meta: { localTags: query.tags },
    // The database is on the device: being offline must never pause a read.
    networkMode: 'always',
    // Fresh until a write says otherwise (`connectLocalQueries`), never by the clock.
    staleTime: Infinity,
    retry: false,
    structuralSharing: (before: unknown, after: unknown) =>
      deepFreeze(replaceEqualDeep(before, after)),
  });
}

/** Reads the local database and stays up to date. See the top of this file. */
export function useLocal<T>(query: Query<T>): UseQueryResult<T> {
  const { local } = useServices();
  return useQuery(localQuery(local, query));
}

/**
 * Makes every `useLocal` follow the database: when a change is saved, the queries that depend
 * on what it touched read again, and only those. Called once, in `services.ts`.
 */
export function connectLocalQueries(local: LocalStore, queryClient: QueryClient): () => void {
  return local.subscribe((changed) => {
    void queryClient.invalidateQueries({
      predicate: (query) => {
        if (query.queryKey[0] !== LOCAL) return false;
        if (changed.has(tags.everything)) return true;
        const depends = query.meta?.localTags as readonly string[] | undefined;
        return depends === undefined || depends.some((tag) => changed.has(tag));
      },
    });
  });
}

/**
 * The commands of the write layer, on behalf of the person signed in. The only way a screen
 * changes an order, a shift or a cash movement.
 */
export function usePos(): PosCommands {
  const { local } = useServices();
  const session = useSessionState();
  const staffId = session.status === 'signedIn' ? session.user.id : null;
  return useMemo(() => {
    if (staffId === null) throw new Error('usePos needs a signed-in session.');
    return local.actingAs(staffId);
  }, [local, staffId]);
}

/** The device's clock, to the half minute: an age on screen grows without anything changing. */
const clock = {
  now: Date.now(),
  listeners: new Set<() => void>(),
  timer: undefined as ReturnType<typeof setInterval> | undefined,
};

function subscribeToClock(listener: () => void): () => void {
  // Nobody was looking, so nobody kept it: React reads it again right after subscribing.
  if (clock.listeners.size === 0) clock.now = Date.now();
  clock.listeners.add(listener);
  clock.timer ??= setInterval(() => {
    clock.now = Date.now();
    for (const each of [...clock.listeners]) each();
  }, 30_000);
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size > 0) return;
    clearInterval(clock.timer);
    clock.timer = undefined;
  };
}

const readClock = (): number => clock.now;

/** The device's clock, good to the half minute: for an age on screen ("hace 12 min"). */
export function useClock(): number {
  return useSyncExternalStore(subscribeToClock, readClock);
}

/** The push loop, as it is now: sending, waiting to try again, or with nothing to do. */
export function usePush(): PushState {
  const { pusher } = useServices();
  return useSyncExternalStore(pusher.subscribe, pusher.getState);
}

/**
 * What this device still has to send, in the one shape the shell shows: all sent, some
 * waiting, or something for a person to look at. Only asked on a device that uses the POS
 * data: nobody else ever opens the local database.
 */
export function useOutboxStatus(): OutboxStatus {
  const { local } = useServices();
  const { active } = useSync();
  const push = usePush();
  const connection = useConnectionStatus();
  const now = useClock();
  const summary = useQuery({ ...localQuery(local, q.outbox()), enabled: active });
  // The answer of a moment ago is older than the clock's last tick by at most what it shows.
  return outboxStatus(active ? summary.data : undefined, push, connection, now);
}

export function useSync(): SyncState {
  const { sync } = useServices();
  return useSyncExternalStore(sync.subscribe, sync.getState);
}

/** The one word about the data on the device: 'upToDate', 'syncing', 'offline'... */
export function useSyncStatus(): SyncStatus {
  return syncStatus(useSync());
}

/** How long the device may be busy with the server before a screen says so. */
const QUIET_MS = 1200;

/**
 * True while the device has been talking to the server for longer than a moment: the first
 * snapshot on a slow network, or catching up after hours offline. The pull of every few
 * seconds is over long before, so it never shows: "Sincronizando…" is for when it lasts.
 */
export function useLastingSync(quietMs: number = QUIET_MS): boolean {
  const busy = useSync().phase !== 'idle';
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => {
      setLasting(true);
    }, quietMs);
    return () => {
      clearTimeout(timer);
      setLasting(false);
    };
  }, [busy, quietMs]);
  return busy && lasting;
}
