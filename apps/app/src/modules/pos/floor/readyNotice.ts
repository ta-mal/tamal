import type { Floor } from '../../../local/queries';
import { S } from '../../../strings';
import type { KitchenStaff } from '../order/allergy';
import { kitchenWaitOf } from './kitchenWait';
import { holderOf } from './waiterWaits';

/**
 * TM-2108 (proposed, recommended default, waiter loop r117): the line "Mesa 4 lista" that shows on
 * any screen while a dish of the waiter's own tables is marked Listo and not served. Pure
 * functions over the floor, against the clock they are given. Only her own tables (`holderOf`,
 * the owner rule of the tile); Cocina's and Barra's "Listo" both count (no station filter).
 */

export interface ReadyTable {
  tableId: string;
  label: string;
  /** The order "Ver mesa" opens. */
  orderId: string;
  /** What is ready now ("all", or "2/3" plates): a new mark is a new arrival. */
  mark: string;
}

/** The waiter's own tables with at least one dish marked Listo and not yet served. */
export function readyTablesOf(
  floor: Floor,
  staffId: string,
  nowMs: number,
  options: { kitchen?: KitchenStaff | undefined } = {},
): ReadyTable[] {
  const found: ReadyTable[] = [];
  for (const { tables } of floor.areas) {
    for (const each of tables) {
      const first = each.orders[0];
      if (first === undefined || holderOf(each) !== staffId) continue;
      // No `stations`: a bar's Listo counts as the kitchen's does.
      const wait = kitchenWaitOf(each.orders, nowMs, { kitchen: options.kitchen });
      if (wait === null) continue;
      let mark: string | null = null;
      if (wait.state === 'ready') mark = 'all';
      else if (wait.state === 'waiting' && wait.done !== undefined) {
        mark = `${String(wait.done.ready)}/${String(wait.done.total)}`;
      }
      if (mark === null) continue;
      found.push({ tableId: each.table.id, label: each.table.label, orderId: first.id, mark });
    }
  }
  return found;
}

/** What the line remembers: tables she opened (and what was ready then), and what chimed. */
export interface NoticeMemory {
  seen: Readonly<Record<string, string>>;
  /** Keys shown at the last reading; null before the first one (nothing chimes for it). */
  announced: ReadonlySet<string> | null;
}

export const EMPTY_MEMORY: NoticeMemory = { seen: {}, announced: null };

const keyOf = (table: ReadyTable) => `${table.tableId}|${table.mark}`;

/** Her opening a table clears it from the line until something more of it is ready. */
export function openedTable(memory: NoticeMemory, table: ReadyTable): NoticeMemory {
  return { ...memory, seen: { ...memory.seen, [table.tableId]: table.mark } };
}

export interface NoticeStep {
  /** The tables the line names. */
  shown: ReadyTable[];
  /** Those that arrived since the last reading: one chime for all of them. */
  fresh: ReadyTable[];
  memory: NoticeMemory;
}

/** One reading of the floor: what the line names, what is new, and the next memory. */
export function stepNotice(memory: NoticeMemory, ready: readonly ReadyTable[]): NoticeStep {
  const shown = ready.filter((table) => memory.seen[table.tableId] !== table.mark);
  const seen: Record<string, string> = {};
  for (const table of ready) {
    const mark = memory.seen[table.tableId];
    if (mark === table.mark) seen[table.tableId] = mark;
  }
  const fresh =
    memory.announced === null ? [] : shown.filter((table) => !memory.announced?.has(keyOf(table)));
  return { shown, fresh, memory: { seen, announced: new Set(shown.map(keyOf)) } };
}

/** The line's words, or null when nothing is ready. */
export function noticeLine(tables: readonly ReadyTable[]): string | null {
  const [only, ...rest] = tables;
  if (only === undefined) return null;
  return rest.length === 0
    ? S.pos.readyNotice.one(only.label)
    : S.pos.readyNotice.many(tables.length);
}
