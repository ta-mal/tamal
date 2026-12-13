import type { Area, Station, Table } from '@tamal/api-client';

/**
 * The rules of the floor and station screens, with no screen in them (contract 3, "Floor and
 * stations"): the order rows are shown in, what a manager may type, and what to send to move a
 * row. The server checks everything again.
 */

/** The contract's limits: a name is 1 to 120 characters, a table label 1 to 20. */
export const MAX_NAME = 120;
export const MAX_LABEL = 20;
export const MAX_SEATS = 999;

const collator = new Intl.Collator('es-MX', { numeric: true, sensitivity: 'base' });

interface Numbered {
  sort_order?: number | undefined;
}

function byNumberThen<T extends Numbered>(rows: readonly T[], text: (row: T) => string): T[] {
  return [...rows].sort(
    (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || collator.compare(text(a), text(b)),
  );
}

/** Areas as the POS shows them: by number, then by name. */
export function orderedAreas(rows: readonly Area[]): Area[] {
  return byNumberThen(rows, (r) => r.name);
}

/** Tables by number, then by label, so 2 comes before 10. */
export function orderedTables(rows: readonly Table[]): Table[] {
  return byNumberThen(rows, (r) => r.label);
}

/** Stations have no number: by name. */
export function orderedStations(rows: readonly Station[]): Station[] {
  return [...rows].sort((a, b) => collator.compare(a.name, b.name));
}

export interface Move {
  id: string;
  sort_order: number;
}

/**
 * What to send to move `id` one place up (-1) or down (+1) in `shown` (rows already in the
 * order on screen). Neighbours with their own numbers trade them. Otherwise (rows that share
 * the default 0) every row gets its place in the list as its number, so they can be moved too.
 * Only rows whose number changes are listed, the moved one first. Nothing to send at either end
 * of the list or for an unknown row.
 */
export function moveInOrder(
  shown: readonly { id: string; sort_order?: number | undefined }[],
  id: string,
  by: -1 | 1,
): Move[] {
  const from = shown.findIndex((r) => r.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= shown.length) return [];
  const mine = shown[from];
  const other = shown[to];
  if (mine === undefined || other === undefined) return [];
  const a = mine.sort_order ?? 0;
  const b = other.sort_order ?? 0;
  // Two neighbours with their own numbers just trade them: two writes, whatever the list holds.
  // Not when a third row shares either number: labels tell those apart, so a trade could put
  // the moved row on the wrong side of it.
  if (a !== b && shown.filter((r) => [a, b].includes(r.sort_order ?? 0)).length === 2) {
    return [
      { id: mine.id, sort_order: b },
      { id: other.id, sort_order: a },
    ];
  }
  const next = [...shown];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return [];
  next.splice(to, 0, moved);
  const changes = next
    .map((r, index) => ({ id: r.id, sort_order: index, was: r.sort_order ?? 0 }))
    .filter((r) => r.sort_order !== r.was)
    .map(({ id: rowId, sort_order }) => ({ id: rowId, sort_order }));
  return [...changes.filter((c) => c.id === id), ...changes.filter((c) => c.id !== id)];
}

/** The number for a row added at the end. */
export function nextSortOrder(rows: readonly Numbered[]): number {
  return rows.length === 0 ? 0 : Math.max(...rows.map((r) => r.sort_order ?? 0)) + 1;
}

export type Checked<T> = { ok: true; value: T } | { ok: false };

function text(raw: string, max: number): Checked<string> {
  const value = raw.trim();
  return value === '' || value.length > max ? { ok: false } : { ok: true, value };
}

/** An area's or a station's name. */
export function checkName(raw: string): Checked<string> {
  return text(raw, MAX_NAME);
}

/** A table's label. */
export function checkLabel(raw: string): Checked<string> {
  return text(raw, MAX_LABEL);
}

/** Seats: empty means "not said", else a whole number from 1 to 999. */
export function parseSeats(raw: string): Checked<number | null> {
  const value = raw.trim();
  if (value === '') return { ok: true, value: null };
  if (!/^[0-9]{1,3}$/.test(value)) return { ok: false };
  const seats = Number(value);
  return seats >= 1 && seats <= MAX_SEATS ? { ok: true, value: seats } : { ok: false };
}

/**
 * Another table of the place already has this label. `tables` are all the active tables of the
 * location; `exceptId` is the table being saved.
 */
export function labelTaken(tables: readonly Table[], label: string, exceptId?: string): boolean {
  return tables.some((t) => t.id !== exceptId && t.label === label);
}

/** The list with `row` in place of the one with its id, or added at the end when new. */
export function replaceRow<T extends { id: string }>(rows: readonly T[], row: T): T[] {
  return rows.some((r) => r.id === row.id)
    ? rows.map((r) => (r.id === row.id ? row : r))
    : [...rows, row];
}

export function dropRow<T extends { id: string }>(rows: readonly T[], id: string): T[] {
  return rows.filter((r) => r.id !== id);
}
