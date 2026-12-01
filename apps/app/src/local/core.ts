import { migrate, SCHEMA_VERSION } from '../db/schema';
import type { LocalDb, Row, SqlStatement, SqlValue } from '../db/types';

/**
 * The inside of the local store: the one connection, the one write lock, and the list of who
 * wants to know when something changed. `commands.ts`, `apply.ts` and `outbox.ts` are built on
 * `write`; `queries.ts` on `read`. Nothing outside `src/local` sees this file's types.
 *
 * Why a lock in JavaScript when SQLite has transactions: the door to the database (`LocalDb`)
 * takes a whole transaction in one call, so that none is ever left open across the bridge to
 * the native side. A change that depends on what is there (add a line to this order, merge
 * what the server sent into it) therefore reads first and writes after, and the lock is what
 * makes the two one step. There is one connection and one app on it, so the lock is enough;
 * `expectRev` (rows.ts) is the second lock, inside the transaction, for the day it is not.
 */

/** A change key: what a write touched, and what a query depends on. */
export type Tag = string;

export const tags = {
  /** The location, the settings, the cursor, the device's identity. */
  state: 'state',
  catalog: (kind: string): Tag => `catalog:${kind}`,
  /** Any order: what a list of orders depends on. */
  orders: 'orders',
  order: (id: string): Tag => `order:${id}`,
  shifts: 'shifts',
  /** Payments and cash movements: what a shift's cash depends on. */
  cash: 'cash',
  outbox: 'outbox',
  /** Everything on the device was replaced: every query runs again. */
  everything: '*',
} as const;

/** Reading only: what a query is given. It cannot write by construction. */
export interface Reader {
  query(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;
}

/** One unit of work under the write lock: read, decide, and say what to save. */
export interface Tx extends Reader {
  /** The device's clock for this change, read once. */
  readonly nowMs: number;
  /** Statements for the one transaction this unit ends with. */
  add(...statements: SqlStatement[]): void;
  /** What the change touches, for the queries that depend on it. */
  touch(...changed: Tag[]): void;
  /** How many statements wait to be saved: 0 means this unit changes nothing so far. */
  pending(): number;
}

/** A typed read. `key` names it (and its arguments); `tags` say when to run it again. */
export interface Query<T> {
  readonly key: readonly (string | number | boolean | null)[];
  readonly tags: readonly Tag[];
  run(db: Reader): Promise<T>;
}

export interface DatabaseInfo {
  engine: string;
  persistent: boolean;
  durability: string;
  schemaVersion: number;
}

// Function-typed properties: they do not use `this`, so the store can hand them on as they are.
export interface Core {
  /** Opens the database and brings its schema up to date, once. */
  ready: () => Promise<DatabaseInfo>;
  read: <T>(query: Query<T>) => Promise<T>;
  write: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
  subscribe: (listener: (changed: ReadonlySet<Tag>) => void) => () => void;
  now: () => number;
}

export interface CoreOptions {
  /** `platform.openDatabase`. Called once, the first time anything needs the database. */
  open: () => Promise<LocalDb>;
  /** The device's clock. */
  now?: () => number;
}

/** Makes what a read returned read-only, all the way down: to change it, call a command. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const inner of Object.values(value)) deepFreeze(inner);
  return value;
}

function asError(reason: unknown): Error {
  // The desktop shell rejects with the text of the Rust error, not with an Error.
  return reason instanceof Error ? reason : new Error(String(reason));
}

export function createCore(options: CoreOptions): Core {
  const now = options.now ?? Date.now;
  const listeners = new Set<(changed: ReadonlySet<Tag>) => void>();
  let opening: Promise<{ db: LocalDb; info: DatabaseInfo }> | undefined;
  /** The tail of the queue of writers: each waits for the one before it, failed or not. */
  let lastWrite: Promise<unknown> = Promise.resolve();

  function open(): Promise<{ db: LocalDb; info: DatabaseInfo }> {
    opening ??= (async () => {
      const db = await options.open();
      await migrate(db);
      const info: DatabaseInfo = {
        engine: db.engine,
        persistent: db.persistent,
        durability: db.durability,
        schemaVersion: SCHEMA_VERSION,
      };
      return { db, info };
    })();
    // A failure to open is not remembered: the next call tries again.
    opening.catch(() => {
      opening = undefined;
    });
    return opening;
  }

  async function runWrite<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const { db } = await open();
    const statements: SqlStatement[] = [];
    const changed = new Set<Tag>();
    const tx: Tx = {
      nowMs: now(),
      query: (sql, params) => db.query(sql, params),
      add: (...more) => {
        statements.push(...more);
      },
      touch: (...more) => {
        for (const each of more) changed.add(each);
      },
      pending: () => statements.length,
    };
    let result: T;
    try {
      result = await work(tx);
      await db.batch(statements);
    } catch (reason) {
      throw asError(reason);
    }
    if (changed.size > 0) {
      for (const listener of [...listeners]) {
        try {
          listener(changed);
        } catch {
          // A listener that throws must not undo, or hide, a change that is already saved.
        }
      }
    }
    return result;
  }

  return {
    now,

    async ready() {
      return (await open()).info;
    },

    async read(query) {
      const { db } = await open();
      try {
        return deepFreeze(await query.run(db));
      } catch (reason) {
        throw asError(reason);
      }
    },

    write(work) {
      const run = lastWrite.then(() => runWrite(work));
      lastWrite = run.catch(() => undefined);
      return run;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The first row of a read, or undefined. */
export async function firstRow(
  db: Reader,
  sql: string,
  params?: readonly SqlValue[],
): Promise<Row | undefined> {
  return (await db.query(sql, params))[0];
}
