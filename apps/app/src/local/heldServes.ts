import type { LocalDb } from '../db/types';
import { uuidv7 } from './orderDocs';
import { writable } from './orderStore';

/**
 * #1762: the "Lista para servir" taps still in their 5 s "Deshacer" (#1543), written down in the
 * tablet's own database (`serve_held`, beside its orders and their outbox) at the tap, before the
 * chip goes, so a tablet that closes, reloads or dies within those seconds still saves them when
 * it opens again (`HeldServes`). `served` is set once and has no fact that undoes it, so the mark
 * itself waits out the "Deshacer"; only the record of the tap is kept here. Each order's mark
 * carries its event id from the tap: saving it twice adds one event. Leaving the location empties
 * the table (`clearLocal`).
 */

/** This page load: a tap of another one (before a reload or a crash) is no floor's any more. */
export const PAGE = uuidv7();

/**
 * How old another page's tap must be before this one saves it: past its 5 s "Deshacer" and a
 * margin, so a second tab still open on the tablet keeps its own "Deshacer" (it saves its taps
 * at 5 s and drops their records).
 */
export const LEFT_AFTER_MS = 8_000;

/** A tap stamped more than this after now is not waited on (`leftByClosedPages`). */
const FUTURE_MS = 60_000;

export interface HeldTarget {
  orderId: string;
  lineIds: string[];
  remakeIds?: string[] | undefined;
  /** The `served` event's id, made at the tap. */
  eventId: string;
}

export interface HeldServe {
  id: string;
  page: string;
  /** The device it was tapped on: a tablet paired again since saves none of it. */
  device: string;
  /** Who tapped: the mark is saved in their name. */
  by: string;
  tappedAt: number;
  targets: HeldTarget[];
}

const strings = (raw: unknown): raw is string[] =>
  Array.isArray(raw) && raw.every((x) => typeof x === 'string');

function isTarget(raw: unknown): raw is HeldTarget {
  if (typeof raw !== 'object' || raw === null) return false;
  const t = raw as Record<string, unknown>;
  return (
    typeof t.orderId === 'string' &&
    typeof t.eventId === 'string' &&
    strings(t.lineIds) &&
    (t.remakeIds === undefined || strings(t.remakeIds))
  );
}

// TODO: #1801 cap the number of targets and ids and their length.
function isHeld(raw: unknown): raw is HeldServe {
  if (typeof raw !== 'object' || raw === null) return false;
  const h = raw as Record<string, unknown>;
  return (
    typeof h.id === 'string' &&
    typeof h.page === 'string' &&
    typeof h.device === 'string' &&
    typeof h.by === 'string' &&
    typeof h.tappedAt === 'number' &&
    Number.isFinite(h.tappedAt) &&
    Array.isArray(h.targets) &&
    h.targets.every(isTarget)
  );
}

function parsed(doc: unknown): HeldServe | null {
  try {
    const raw: unknown = JSON.parse(String(doc));
    return isHeld(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Every tap written down; a row that does not read as one is removed, never tried. */
export async function readHeldServes(database: () => Promise<LocalDb>): Promise<HeldServe[]> {
  const db = await database();
  const rows = await db.query(`SELECT id, doc FROM serve_held`);
  const held: HeldServe[] = [];
  for (const row of rows) {
    const id = String(row.id);
    const mark = parsed(row.doc);
    if (mark !== null && mark.id === id) held.push(mark);
    // One that will not go is skipped, not let stop the others (security review round 3).
    else await dropHeldServe(database, id).catch(() => undefined);
  }
  return held;
}

/** Written down before the chip goes; refused on a window that keeps no data (`not_saved`). */
export async function putHeldServe(
  database: () => Promise<LocalDb>,
  mark: HeldServe,
): Promise<void> {
  const db = await writable(database);
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO serve_held (id, doc) VALUES (?, ?)`,
      params: [mark.id, JSON.stringify(mark)],
    },
  ]);
}

export async function dropHeldServe(database: () => Promise<LocalDb>, id: string): Promise<void> {
  const db = await database();
  await db.batch([{ sql: `DELETE FROM serve_held WHERE id = ?`, params: [id] }]);
}

/**
 * The taps a closed page left on this device, saved once when the tablet opens again: `due`, past
 * `LEFT_AFTER_MS`; `next`, when the youngest of the others is (null: none). A tap of another
 * device (the tablet was paired again) is dropped here, never saved.
 */
export async function leftByClosedPages(
  database: () => Promise<LocalDb>,
  device: string,
  now: number,
): Promise<{ due: HeldServe[]; next: number | null }> {
  const due: HeldServe[] = [];
  let next: number | null = null;
  for (const held of await readHeldServes(database)) {
    if (held.page === PAGE) continue;
    if (held.device !== device) {
      await dropHeldServe(database, held.id).catch(() => undefined); // as in `readHeldServes`
      continue;
    }
    const at = held.tappedAt + LEFT_AFTER_MS;
    // A tap stamped well past now (a clock set back since, or a planted row) is saved at once,
    // at now (`saveHeldServedForDevice` takes the earlier): never waited on for ever.
    if (at <= now || held.tappedAt > now + FUTURE_MS) due.push(held);
    else next = next === null ? at : Math.min(next, at);
  }
  return { due, next };
}

/**
 * One look of `HeldServes`: saves each due tap (`save`, once per order) unless a look before is
 * still saving it (`inFlight`), and strikes it out once every save settled, saved or not (a tap
 * whose order is gone, or whose tapper may no longer sell, is not tried at every start). `next`:
 * when to look again; `settled`: every save this look started is done.
 */
export async function saveLeftTaps(
  database: () => Promise<LocalDb>,
  device: string,
  now: number,
  save: (mark: HeldServe, target: HeldTarget) => Promise<unknown>,
  inFlight: Set<string>,
): Promise<{ next: number | null; settled: Promise<void> }> {
  const { due, next } = await leftByClosedPages(database, device, now);
  const saving: Promise<void>[] = [];
  for (const mark of due) {
    if (inFlight.has(mark.id)) continue;
    inFlight.add(mark.id);
    saving.push(
      // `async`: a save that throws at once is a rejection, so it cannot stop the others.
      Promise.allSettled(mark.targets.map(async (target) => save(mark, target)))
        .then(() => dropHeldServe(database, mark.id))
        .catch(() => undefined) // still written down: the next start tries it again
        .finally(() => {
          inFlight.delete(mark.id);
        }),
    );
  }
  return { next, settled: Promise.all(saving).then(() => undefined) };
}
