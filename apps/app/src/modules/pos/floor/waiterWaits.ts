import type { Order, Station } from '@tamal/api-client';
import { KITCHEN_SLOW_MIN, minutesSince } from '../../../local/kitchenDocs';
import { waitingLines } from '../../../local/lineHold';
import type { Floor, FloorTable } from '../../../local/queries';
import type { KitchenStaff } from '../order/allergy';
import { unsentLines } from '../orders';
import { tableKitchenLive } from './floor';
import { kitchenWaitOf } from './kitchenWait';

/**
 * #1813 ("espera-por-mesero", approved by ERMO 2026-12-27, waiter loop r48): what the floor says
 * about waiting per waiter, and about a dish nobody sent. Pure functions over the documents,
 * against the clock they are given and the same slow mark as the tiles (`KITCHEN_SLOW_MIN`), so a
 * chip, a tile and Cocina agree.
 */

export interface WaitReadOptions {
  stations?: readonly Station[] | undefined;
  kitchen?: KitchenStaff | undefined;
  served?: ReadonlySet<string> | undefined;
}

/**
 * How long the oldest dish still not sent has waited (whole minutes), or null when every dish
 * went. A dish held on purpose ("En espera") is not forgotten and does not count (#1714).
 */
export function unsentWaitOf(
  orders: readonly Order[],
  nowMs: number,
): { minutes: number; slow: boolean } | null {
  let oldest: number | null = null;
  for (const order of orders) {
    const heldIds = new Set(waitingLines(order).map((line) => line.id));
    for (const line of unsentLines(order)) {
      if (heldIds.has(line.id)) continue;
      const at = Date.parse(line.created_at);
      if (Number.isNaN(at)) continue;
      oldest = oldest === null ? at : Math.min(oldest, at);
    }
  }
  if (oldest === null) return null;
  const minutes = minutesSince(new Date(oldest).toISOString(), nowMs);
  return { minutes, slow: minutes >= KITCHEN_SLOW_MIN };
}

/**
 * A table's wait in whole minutes: the kitchen's when food is out, else the dish nobody sent.
 * Null when nothing waits (free, billed, paid, or every dish served).
 */
export function tableWaitOf(
  orders: readonly Order[],
  nowMs: number,
  options: WaitReadOptions = {},
): number | null {
  // TM-2303: a table at "Cuenta pedida" with dishes after the bill still waits on them.
  if (orders.length === 0 || !tableKitchenLive(orders, nowMs)) return null;
  const kitchen = kitchenWaitOf(orders, nowMs, options);
  if (kitchen?.state === 'waiting') return kitchen.minutes;
  if (kitchen !== null) return null;
  return unsentWaitOf(orders, nowMs)?.minutes ?? null;
}

export interface WaiterChip {
  staffId: string;
  name: string;
  /** Tables of the floor that waiter holds with an open order. */
  tables: number;
  /** The longest wait among them, in whole minutes; null: nobody of theirs waits. */
  longest: number | null;
  slow: boolean;
  /** TM-1948: signed in today and holding no table: "Pepe · 0", faded, after the others. */
  idle: boolean;
}

/** A waiter who signed in today, from the server's "Hoy trabajan" list. */
export interface WorkingWaiter {
  id: string;
  name: string;
}

/** The chip's name: first name only. */
const firstNameOf = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/** The waiter a table is read as: who holds its first order (as the tile's name does). */
export const holderOf = (floorTable: FloorTable): string | undefined =>
  floorTable.orders[0]?.assigned_to;

/**
 * One chip per waiter holding a table, the longest wait first (those with none last, by name).
 * Counts every table of the floor, whatever area is chosen.
 * TODO: #1816 count within the chosen area, or say so when the filter shows none.
 * TM-1948: `working` (who signed in today) adds a chip "Pepe · 0" for each such waiter with no
 * table, after all the others, by name.
 */
export function waiterChips(
  floor: Floor,
  nowMs: number,
  options: WaitReadOptions = {},
  working: readonly WorkingWaiter[] = [],
): WaiterChip[] {
  const found = new Map<string, WaiterChip>();
  for (const { tables } of floor.areas) {
    for (const floorTable of tables) {
      const staffId = holderOf(floorTable);
      if (staffId === undefined) continue;
      const wait = tableWaitOf(floorTable.orders, nowMs, options);
      const chip = found.get(staffId) ?? {
        staffId,
        name: firstNameOf(floor.names[staffId] ?? '?'),
        tables: 0,
        longest: null,
        slow: false,
        idle: false,
      };
      chip.tables += 1;
      if (wait !== null && (chip.longest === null || wait > chip.longest)) chip.longest = wait;
      chip.slow = chip.longest !== null && chip.longest >= KITCHEN_SLOW_MIN;
      found.set(staffId, chip);
    }
  }
  const busy = [...found.values()].sort(
    (a, b) => (b.longest ?? -1) - (a.longest ?? -1) || a.name.localeCompare(b.name, 'es') || 0,
  );
  const idle: WaiterChip[] = working
    .filter((person) => !found.has(person.id))
    .map((person) => ({
      staffId: person.id,
      name: firstNameOf(person.name),
      tables: 0,
      longest: null,
      slow: false,
      idle: true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  return [...busy, ...idle];
}

/** The tables one waiter holds, the longest wait first. */
export function tablesOfWaiter(
  tables: readonly FloorTable[],
  staffId: string,
  nowMs: number,
  options: WaitReadOptions = {},
): FloorTable[] {
  const wait = (each: FloorTable): number => tableWaitOf(each.orders, nowMs, options) ?? -1;
  return tables
    .filter((each) => holderOf(each) === staffId)
    .sort((a, b) => wait(b) - wait(a) || a.table.label.localeCompare(b.table.label, 'es'));
}
