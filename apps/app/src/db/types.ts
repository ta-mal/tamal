/**
 * The one door to the local database.
 *
 * Every platform has real SQLite behind it, reached a different way (see `drivers/`). The
 * local store (`src/local`) is the only code that holds one of these: screens read and write
 * through the store, never with SQL of their own (ESLint refuses the import).
 *
 * The SQL that goes through it is kept plain on purpose: `INSERT [OR REPLACE] INTO t (...)
 * VALUES (...)`, `UPDATE ... WHERE`, `DELETE FROM t [WHERE ...]`, `SELECT`. The phone driver
 * reads each statement's first words to decide how to run it, so nothing clever belongs here.
 */

export type SqlValue = string | number | null;

export type Row = Record<string, SqlValue>;

export interface SqlStatement {
  sql: string;
  params?: readonly SqlValue[];
}

export interface LocalDb {
  /** For the status line: which SQLite this is and where the file lives. */
  readonly engine: string;
  /** False when the data will not survive closing the app (a browser without storage access). */
  readonly persistent: boolean;
  /**
   * How a saved change is kept, as SQLite reports it: the journal mode and `synchronous`
   * ("wal, synchronous=2"). Every driver must give `synchronous` 2 (FULL) or more: a
   * transaction that was confirmed is on the disk, and one that was cut short is undone whole
   * the next time the file is opened. Shown in the diagnostics screen.
   */
  readonly durability: string;

  query(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;

  /**
   * Runs every statement in ONE transaction: all of them are saved, or none.
   * This is the only way to write, so a crash can never leave half a document behind, and
   * no transaction is ever left open across two calls.
   */
  batch(statements: readonly SqlStatement[]): Promise<void>;
}

/** What `PRAGMA journal_mode` and `PRAGMA synchronous` answered, as one line. */
export function describeDurability(
  journalMode: SqlValue | undefined,
  synchronous: SqlValue | undefined,
): string {
  return `${String(journalMode ?? '?').toLowerCase()}, synchronous=${String(synchronous ?? '?')}`;
}
