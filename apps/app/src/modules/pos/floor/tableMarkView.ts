import type { Table } from '@tamal/api-client';
import type { FloorTable } from '../../../local/queries';

/**
 * #1923 (proposed, "apartar-mesa"): what a free table shows of its hold and its service mark, the
 * hours a hold is offered, and what "Sentar" does. Pure: no screen, no clock of its own.
 */

/** What the card shows: out of service wins over a hold; none for a table with neither. */
export function tableMark(table: Table): 'out' | 'held' | null {
  if (table.service?.out_of_service === true) return 'out';
  // TODO: #1939 a hold past its day shows free once the server ends it.
  if (table.hold?.held === true) return 'held';
  return null;
}

/** The hour and the name of the hold, each null when there is none. */
export function holdParts(table: Table): { heldFor: string | null; name: string | null } {
  const hold = table.hold;
  const name = hold?.name?.trim() ?? '';
  return { heldFor: hold?.held_for ?? null, name: name === '' ? null : name };
}

/**
 * Free to seat: free (`tableActions.isFree`: no open order, not joined to another) and neither
 * held nor out of service. Written out here so `tableActions` can use it without a cycle.
 */
export const seatable = (each: FloorTable): boolean =>
  each.orders.length === 0 && each.joinedInto === undefined && tableMark(each.table) === null;

/** How many tables of an area are free to seat. */
export const freeCount = (tables: readonly FloorTable[]): number => tables.filter(seatable).length;

/** How many hours a hold is offered, every half hour from the next one. */
const SLOTS = 8;

/** The hour and minute on a wall clock in `timeZone` (a zone it cannot read: the tablet's own). */
function clockIn(nowMs: number, timeZone: string): [number, number] {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(nowMs));
    const at = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
    return [at('hour'), at('minute')];
  } catch {
    const now = new Date(nowMs);
    return [now.getHours(), now.getMinutes()];
  }
}

/** "21:00"-style hours: the next half hours in the location's time, from `nowMs`. */
export function holdTimes(nowMs: number, timeZone: string): string[] {
  const [hh, mm] = clockIn(nowMs, timeZone);
  const first = (Math.floor((hh * 60 + mm) / 30) + 1) * 30;
  return Array.from({ length: SLOTS }, (_, i) => {
    const minutes = (first + i * 30) % 1440;
    const h = String(Math.floor(minutes / 60)).padStart(2, '0');
    const m = String(minutes % 60).padStart(2, '0');
    return `${h}:${m}`;
  });
}

/**
 * "Sentar" on a marked table: a hold is taken off (a failure there never stops the seating: the
 * guests are at the door), an out-of-service mark is left as it is. The table then opens as for
 * any free table.
 */
export async function seatAnyway({
  table,
  clear,
  open,
}: {
  table: Table;
  /** Takes the hold off with the person's own session (`markTable`, kind hold, off). */
  clear: () => Promise<void>;
  open: () => void;
}): Promise<void> {
  if (tableMark(table) === 'held') {
    try {
      await clear();
    } catch {
      // the mark stays; seating goes on
    }
  }
  open();
}
