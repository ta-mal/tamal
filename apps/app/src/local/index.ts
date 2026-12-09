import type { PosSnapshot, PullResponse } from '@tamal/api-client';
import type { ApplyReport } from './apply';
import type { CheckReport } from './check';
import type { PosCommands } from './commands';
import type { CoreOptions, DatabaseInfo, Query, Tag } from './core';
import type { DeviceIdentity } from './device';
import type { Outbox } from './outbox';
import type { PruneReport } from './prune';

/**
 * The local database of the POS, as the rest of the app sees it: `services.local`.
 *
 * - Screens read with `useLocal(q.something())` and write with `usePos().something(...)`
 *   (`react.ts`). There is no other way in: nothing here hands out the database itself.
 * - The sync engine (`sync.ts`) feeds it what the server sends (`incoming`).
 * - The push loop (`push.ts`) takes what waits from `outbox`.
 *
 * The rules for screen authors and the reasoning: docs/tamal/06-local-data.md.
 */
export interface LocalStore {
  /** Opens the database, once, and brings its schema up to date. Every other call waits for it. */
  ready(): Promise<DatabaseInfo>;
  /** Runs a query of `queries.ts` once. Screens use `useLocal`, which also keeps it fresh. */
  read<T>(query: Query<T>): Promise<T>;
  /** Tells `listener` what every saved change touched. Returns how to stop. */
  subscribe(listener: (changed: ReadonlySet<Tag>) => void): () => void;
  /** The commands of the write layer, on behalf of a staff member. */
  actingAs(staffId: string): PosCommands;
  device: {
    /** This device's identity; its id is made the first time anything asks. */
    identity(): Promise<DeviceIdentity>;
    /** Sets the folio prefix the server gave the device when it was paired (#141). */
    pair(folioPrefix: string): Promise<DeviceIdentity>;
  };
  /** For the sync engine: what the server sent. Each call is one transaction with its cursor. */
  incoming: {
    snapshot(snapshot: PosSnapshot): Promise<ApplyReport>;
    pull(page: PullResponse): Promise<ApplyReport>;
    /** Where the next pull starts. Null: the device has no snapshot yet. */
    cursor(): Promise<string | null>;
  };
  outbox: Outbox;
  /** SQLite's integrity check and this app's own invariants. */
  check(): Promise<CheckReport>;
  /** Removes closed documents older than `keepDays` business days that have nothing waiting. */
  prune(keepDays?: number): Promise<PruneReport>;
}

/** Every command of the write layer, by name. `Unlisted` below keeps the list whole. */
const COMMANDS = [
  'openOrder',
  'addLine',
  'replaceLine',
  'removeLine',
  'voidLine',
  'sendLines',
  'setLineDiscount',
  'setOrderDiscount',
  'moveToTable',
  'setGuests',
  'setOrderNote',
  'assignTo',
  'setChannel',
  'moveLines',
  'splitEqually',
  'unsplit',
  'addPayment',
  'reversePayment',
  'closeOrder',
  'cancelOrder',
  'cancelIfEmpty',
  'reopenOrder',
  'recordPrint',
  'recordTicket',
  'openShift',
  'closeShift',
  'addCashMovement',
  'correctCashMovement',
] as const satisfies readonly (keyof PosCommands)[];

/** A command of `PosCommands` that `COMMANDS` does not name. There must be none. */
type Unlisted = Exclude<keyof PosCommands, (typeof COMMANDS)[number]>;
/** Does not compile when a command was added to the write layer and not to the list above. */
export const EVERY_COMMAND_IS_LISTED: Unlisted extends never ? true : Unlisted = true;

type AnyCommand = (...args: unknown[]) => Promise<unknown>;

/**
 * The local store of the app. What it returns is light: the store itself (the write layer, the
 * merge and money rules, the migrations) is a separate piece of the app, fetched the first
 * time the database is used, and SQLite after it. A person who only uses the back office
 * never downloads either.
 *
 * Nothing changes for the caller: every method waits for that first load, calls keep the order
 * they were made in, and `subscribe` may be called before anything was loaded.
 */
export function createLocalStore(options: CoreOptions): LocalStore {
  const listeners = new Set<(changed: ReadonlySet<Tag>) => void>();
  let loading: Promise<LocalStore> | undefined;

  function store(): Promise<LocalStore> {
    loading ??= import('./store').then(({ createStore }) => {
      const real = createStore(options);
      real.subscribe((changed) => {
        for (const listener of [...listeners]) listener(changed);
      });
      return real;
    });
    // A piece of the app that did not arrive (no network on the very first use) is asked for
    // again by the next call.
    loading.catch(() => {
      loading = undefined;
    });
    return loading;
  }

  function actingAs(staffId: string): PosCommands {
    const commands: Partial<Record<keyof PosCommands, AnyCommand>> = {};
    for (const name of COMMANDS) {
      commands[name] = async (...args) => {
        const real = (await store()).actingAs(staffId) as unknown as Record<string, AnyCommand>;
        const command = real[name];
        if (command === undefined) throw new Error(`The local store has no command ${name}.`);
        return command(...args);
      };
    }
    return commands as unknown as PosCommands;
  }

  return {
    ready: async () => (await store()).ready(),
    read: async (query) => (await store()).read(query),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    actingAs,
    device: {
      identity: async () => (await store()).device.identity(),
      pair: async (folioPrefix) => (await store()).device.pair(folioPrefix),
    },
    incoming: {
      snapshot: async (snapshot) => (await store()).incoming.snapshot(snapshot),
      pull: async (page) => (await store()).incoming.pull(page),
      cursor: async () => (await store()).incoming.cursor(),
    },
    outbox: {
      next: async (limits) => (await store()).outbox.next(limits),
      settle: async (batch, results) => (await store()).outbox.settle(batch, results),
      attempted: async (batch) => (await store()).outbox.attempted(batch),
      refuse: async (batch, message) => (await store()).outbox.refuse(batch, message),
      release: async () => (await store()).outbox.release(),
      retryRefused: async (only) => (await store()).outbox.retryRefused(only),
    },
    check: async () => (await store()).check(),
    prune: async (keepDays) => (await store()).prune(keepDays),
  };
}

export type { ApplyReport } from './apply';
export type { CheckReport } from './check';
export type {
  AddCashMovementInput,
  AddLineInput,
  AddPaymentInput,
  CloseShiftInput,
  OpenOrderInput,
  PosCommands,
} from './commands';
export { type DatabaseInfo, type Query, type Tag, tags } from './core';
export type { DeviceIdentity } from './device';
export type { BatchLimits, Outbox, PushBatch, SentDocument, SettleReport } from './outbox';
export {
  type FlaggedDocument,
  type Floor,
  type FloorArea,
  type FloorTable,
  type LocalCounts,
  type LocalStatus,
  type Menu,
  type OrdersFilter,
  type OutboxDetail,
  type OutboxSummary,
  q,
  type ShiftCashReport,
  type WaitingDocument,
} from './queries';
