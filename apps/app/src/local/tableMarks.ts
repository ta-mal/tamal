import {
  type ApiError,
  isApiError,
  type PinSession,
  type TableHold,
  type TableMarkKind,
  type TableMarkRequest,
  type TableMarks,
  type TableService,
} from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { S } from '../strings';
import { notifyWrite } from './writes';

/**
 * #1923 (proposed, "apartar-mesa", contract section 5.15): a table held for a guest ("Apartada
 * 21:00 · García") or taken out of service, marked on this device. Modelled on a dish's
 * sold-out mark (`availability.ts`): the tablet shows it at once and keeps it in
 * `table_mark_pending` until the server answers; with no network it waits for the next push
 * cycle. The hold and the service mark are two facts of the table, each with its own clock (the
 * later `changed_at` wins, with the tie rules of `vectors/table_marks.json`).
 *
 * Only the table's `hold` / `service` in its floor document change; a pull's older copy never
 * undoes a mark that waits (`keepTableMarks`). The name of who it is held for is personal: it is
 * never logged.
 */

export type HoldFact = Pick<TableHold, 'held' | 'changed_at'> & {
  held_for?: string | null;
  name?: string | null;
  by?: string | null;
};
export type ServiceFact = Pick<TableService, 'out_of_service' | 'changed_at'> & {
  by?: string | null;
};

/** Code points, as the server's rule compares them (not UTF-16 units). */
function compare(a: string, b: string): number {
  const x = Array.from(a, (char) => char.codePointAt(0) ?? 0);
  const y = Array.from(b, (char) => char.codePointAt(0) ?? 0);
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

function byKey(a: readonly (number | string)[], b: readonly (number | string)[]): number {
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? '';
    const y = b[i] ?? '';
    const d =
      typeof x === 'number' && typeof y === 'number' ? x - y : compare(String(x), String(y));
    if (d !== 0) return d;
  }
  return 0;
}

const holdKey = (h: HoldFact): (number | string)[] =>
  h.held
    ? [Date.parse(h.changed_at), 1, h.held_for ?? '', h.name ?? '', h.by ?? '']
    : [Date.parse(h.changed_at), 0, '', '', h.by ?? ''];
const serviceKey = (s: ServiceFact): (number | string)[] => [
  Date.parse(s.changed_at),
  s.out_of_service ? 1 : 0,
  s.by ?? '',
];

/** Whether `incoming` becomes the hold that stands over `held` (null: none yet). */
export function holdStands(held: HoldFact | null, incoming: HoldFact): boolean {
  return held === null || byKey(holdKey(incoming), holdKey(held)) >= 0;
}

/** Whether `incoming` becomes the service mark that stands over `held` (null: none yet). */
export function serviceStands(held: ServiceFact | null, incoming: ServiceFact): boolean {
  return held === null || byKey(serviceKey(incoming), serviceKey(held)) >= 0;
}

/**
 * The name as the server stores it (`clean_hold_name`): control and invisible characters gone,
 * trimmed, runs of white space as one space; none when nothing is left.
 */
export function cleanName(raw: string | null | undefined): string | null {
  const kept = Array.from(raw ?? '', (c) => (PY_SPACE.has(c) ? ' ' : UNPRINTABLE.test(c) ? '' : c));
  const clean = kept.join('').replace(/ +/g, ' ').trim();
  return clean === '' ? null : clean;
}

/** Python's `str.isspace()`: what the server turns into one space. */
const PY_SPACE: ReadonlySet<string> = new Set(
  '9 a b c d 1c 1d 1e 1f 20 85 a0 1680 2000 2001 2002 2003 2004 2005 2006 2007 2008 2009 200a 2028 2029 202f 205f 3000'
    .split(' ')
    .map((hex) => String.fromCodePoint(parseInt(hex, 16))),
);
/** What Python's `str.isprintable()` refuses (every other kind of space is in `PY_SPACE`). */
const UNPRINTABLE = /[\p{C}\p{Z}]/u;

/** The one call a mark makes: the app's client with the tablet's device token. */
export type TableMarkCall = (tableId: string, body: TableMarkRequest) => Promise<TableMarks>;

const FACT = { hold: '$.hold', out_of_service: '$.service' } as const;

/** The table's document says what `fact` (JSON text, or 'null') says. */
function showAs(tableId: string, kind: TableMarkKind, fact: string): SqlStatement {
  return {
    sql: `UPDATE floor_table SET doc = json_set(doc, '${FACT[kind]}', json(?)) WHERE id = ?`,
    params: [fact, tableId],
  };
}

/**
 * Re-applies every mark that still waits on top of the table documents a snapshot or a pull has
 * just written, so a server copy older than the mark never undoes it on the screen.
 */
export const keepTableMarks = (): SqlStatement[] =>
  (['hold', 'out_of_service'] as const).map((kind) => ({
    sql: `UPDATE floor_table SET doc = json_set(doc, '${FACT[kind]}',
            json((SELECT p.fact FROM table_mark_pending p
                   WHERE p.table_id = floor_table.id AND p.kind = '${kind}')))
          WHERE id IN (SELECT table_id FROM table_mark_pending WHERE kind = '${kind}')`,
  }));

/** The marks leave with the location. */
export const clearTableMarks = (): SqlStatement => ({ sql: `DELETE FROM table_mark_pending` });

export async function tableMarksWaiting(db: LocalDb): Promise<number> {
  const [row] = await db.query(`SELECT COUNT(*) AS n FROM table_mark_pending`);
  return Number(row?.n ?? 0);
}

export interface TableMarkInput {
  tableId: string;
  kind: TableMarkKind;
  /** hold: true Apartar, false Quitar apartado. out_of_service: true Fuera de servicio, false back. */
  on: boolean;
  /** Only a hold that is put on: "21:00", or none. */
  heldFor?: string | null;
  /** Only a hold that is put on: who it is for (at most 24 characters), or none. */
  name?: string | null;
  /** The person at the screen: holds `pos.sell` (hold) or `pos.void` (out of service). */
  session: PinSession;
  /** The server's clock as this tablet estimates it (`onServerClock`). */
  nowMs: number;
}

/** The clock of the last mark this tablet stamped on each table and kind, per database. */
const stamped = new WeakMap<LocalDb, Map<string, number>>();

/**
 * Marks the table on this device and keeps the mark for the server, in one transaction with the
 * table's new look. The clock is never before the PIN session started (the server would refuse
 * it) and always after what this tablet last stamped for the table and kind, and after the fact
 * the table shows now: so "Quitar apartado" never ties with the hold it takes off.
 */
export async function markTable(db: LocalDb, input: TableMarkInput): Promise<void> {
  const key = `${input.tableId}:${input.kind}`;
  const [table] = await db.query(`SELECT doc FROM floor_table WHERE id = ?`, [input.tableId]);
  if (table === undefined) throw new Error('This table is not on the floor this tablet holds.');
  const shown = JSON.parse(String(table.doc)) as {
    hold?: HoldFact | null;
    service?: ServiceFact | null;
  };
  const was = (input.kind === 'hold' ? shown.hold : shown.service) ?? null;
  const [waiting] = await db.query(
    `SELECT changed_ms FROM table_mark_pending WHERE table_id = ? AND kind = ?`,
    [input.tableId, input.kind],
  );
  const mine = stamped.get(db) ?? new Map<string, number>();
  const last = Math.max(
    mine.get(key) ?? -Infinity,
    Number(waiting?.changed_ms ?? -Infinity),
    was === null ? -Infinity : Date.parse(was.changed_at),
  );
  let changedMs = Math.max(Math.floor(input.nowMs), Date.parse(input.session.started_at));
  if (changedMs <= last) changedMs = last + 1;
  const at = new Date(changedMs).toISOString();
  const heldFor = input.kind === 'hold' && input.on ? (input.heldFor ?? null) : null;
  const name = input.kind === 'hold' && input.on ? cleanName(input.name) : null;
  const fact =
    input.kind === 'hold'
      ? { held: input.on, held_for: heldFor, name, changed_at: at, by: input.session.staff_id }
      : { out_of_service: input.on, changed_at: at, by: input.session.staff_id };
  await db.batch([
    {
      // `was` stays what the table showed before the first unanswered mark of this fact.
      sql: `INSERT OR REPLACE INTO table_mark_pending
              (table_id, kind, on_, held_for, name, changed_ms, authorized_by, pin_session, fact,
               was, queued_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
                    COALESCE((SELECT was FROM table_mark_pending WHERE table_id = ? AND kind = ?), ?),
                    ?)`,
      params: [
        input.tableId,
        input.kind,
        input.on ? 1 : 0,
        heldFor,
        name,
        changedMs,
        input.session.staff_id,
        JSON.stringify(input.session),
        JSON.stringify(fact),
        input.tableId,
        input.kind,
        JSON.stringify(was),
        input.nowMs,
      ],
    },
    showAs(input.tableId, input.kind, JSON.stringify(fact)),
  ]);
  mine.set(key, changedMs);
  stamped.set(db, mine);
  notifyWrite(); // the floor reads again: the card shows it at once
}

/** An answer of the server that says this mark will never be taken: it is dropped. */
function refusal(error: unknown): boolean {
  // Any 4xx the server gave about this very mark (403, 404, 422 ...) is final; a 401 (the token),
  // a 408 and a 429 pass, so the mark waits.
  return (
    isApiError(error) &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 408, 429].includes(error.status)
  );
}

/** What the server refused of a mark, for the person to read: the table is back as it was. */
let refused: string | null = null;
const refusalListeners = new Set<() => void>();
export const tableRefusals = {
  subscribe: (listener: () => void): (() => void) => {
    refusalListeners.add(listener);
    return () => {
      refusalListeners.delete(listener);
    };
  },
  get: (): string | null => refused,
  say: (message: string | null): void => {
    refused = message;
    for (const listener of [...refusalListeners]) listener();
  },
};

/**
 * Sends the marks that wait, oldest first, one at a time. A `200` (applied or not) is the
 * server's word: the table is shown as it answers and the mark goes, unless a newer mark of the
 * same fact was made while this one was on its way. A refusal (`403`: the person may not any more
 * or the session is bad, `404`, `422`: the clock is more than 5 minutes ahead) drops the mark,
 * puts the fact back as it was and says so. Anything else (no network, a busy server) stops here
 * and throws: the mark waits for the next cycle.
 */
export async function pushTableMarks(db: LocalDb, put: TableMarkCall): Promise<void> {
  const rows = await db.query(
    `SELECT table_id, kind, on_, held_for, name, changed_ms, pin_session, was
       FROM table_mark_pending ORDER BY changed_ms, table_id, kind`,
  );
  for (const row of rows) {
    const tableId = String(row.table_id);
    const kind = String(row.kind) as TableMarkKind;
    const changedMs = Number(row.changed_ms);
    const on = Number(row.on_) === 1;
    const same = {
      sql: `DELETE FROM table_mark_pending WHERE table_id = ? AND kind = ? AND changed_ms = ?`,
      params: [tableId, kind, changedMs],
    };
    const still = `EXISTS (SELECT 1 FROM table_mark_pending WHERE table_id = ? AND kind = ? AND changed_ms = ?)`;
    try {
      const answer = await put(tableId, {
        kind,
        on,
        changed_at: new Date(changedMs).toISOString(),
        pin_session: JSON.parse(String(row.pin_session)) as PinSession,
        ...(kind === 'hold' && on
          ? { held_for: row.held_for as string | null, name: row.name as string | null }
          : {}),
      });
      const standing = JSON.stringify((kind === 'hold' ? answer.hold : answer.service) ?? null);
      // Only when no newer mark of this fact replaced the row meanwhile. A newer one refused
      // later puts the table back to what the server holds now, not to the old look.
      await db.batch([
        {
          sql: `UPDATE table_mark_pending SET was = ?
                WHERE table_id = ? AND kind = ? AND changed_ms <> ?`,
          params: [standing, tableId, kind, changedMs],
        },
        {
          sql: `UPDATE floor_table SET doc = json_set(doc, '${FACT[kind]}', json(?))
                WHERE id = ? AND ${still}`,
          params: [standing, tableId, tableId, kind, changedMs],
        },
        same,
      ]);
    } catch (error) {
      if (!refusal(error)) throw error;
      // Say so: the person saw "Apartada" and would not know it was undone.
      const [named] = await db.query(`SELECT name FROM floor_table WHERE id = ?`, [tableId]);
      tableRefusals.say(
        S.pos.floor.tableMark.refused(String(named?.name ?? ''), (error as ApiError).messageEs),
      );
      await db.batch([
        {
          sql: `UPDATE floor_table SET doc = json_set(doc, '${FACT[kind]}', json(?))
                WHERE id = ? AND ${still}`,
          params: [String(row.was), tableId, tableId, kind, changedMs],
        },
        same,
      ]);
      // A refused mark stands for nothing: the next one keeps its own clock.
      const mine = stamped.get(db);
      if (mine?.get(`${tableId}:${kind}`) === changedMs) mine.delete(`${tableId}:${kind}`);
    }
    notifyWrite();
  }
}
