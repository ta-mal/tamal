/**
 * The one door to the local database (docs/tamal/04-client-stack.md section 4.2, #142).
 *
 * Every platform has real SQLite behind it, reached its own way (`drivers/`): today the
 * browser's WebAssembly build; the native shells of #137 add theirs behind this same interface.
 * Only the local store (`src/local`) holds one of these: screens read through it.
 *
 * The SQL kept plain on purpose (`INSERT [OR REPLACE] INTO`, `DELETE FROM`, `SELECT`), with `?`
 * placeholders, so every driver runs it the same way.
 */

export type SqlValue = string | number | null;

export type Row = Record<string, SqlValue>;

export interface SqlStatement {
  sql: string;
  params?: readonly SqlValue[];
}

export interface LocalDb {
  /** Which SQLite this is and where its file lives, for a status line. */
  readonly engine: string;
  /** False when the data will not survive closing the app (a second tab, no OPFS). */
  readonly persistent: boolean;
  /**
   * True when the data is in memory but the browser has a file this tab could not open (another
   * tab holds it): what is saved there is out of this database's reach, so it cannot empty it.
   */
  readonly fileOutOfReach?: boolean;

  query(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;

  /**
   * Runs every statement in ONE transaction: all of them are saved, or none. This is the only
   * way to write, so a crash never leaves half a page behind and no transaction stays open
   * across two calls.
   */
  batch(statements: readonly SqlStatement[]): Promise<void>;

  /** Lets go of the file (in the browser: ends the worker, so the next open can own it). */
  close(): void;
}
