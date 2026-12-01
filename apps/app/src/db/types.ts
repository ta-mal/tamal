/**
 * The one door to the local database.
 *
 * Every platform has real SQLite behind it, reached a different way (see `drivers/`). The rest
 * of the app only knows this interface and plain SQL with `?` placeholders, so the same
 * queries run on a phone, a tablet, a desktop and in a browser.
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

  query(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;

  /**
   * Runs every statement in ONE transaction: all of them are saved, or none.
   * This is the only way to write, so a crash can never leave half a snapshot behind.
   */
  batch(statements: readonly SqlStatement[]): Promise<void>;
}
