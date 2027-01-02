import type { Order, OrderEvent } from '@tamal/api-client';
import { waitingLines } from '../../../local/lineHold';
import type { Floor } from '../../../local/queries';
import { S } from '../../../strings';
import { platesIn } from '../order/lines';
import { unsentLines } from '../orders';
import { holderOf } from './waiterWaits';

/**
 * TM-2337 (proposed, recommended default, blind loop r173): a table another waiter handed over to
 * her. Read from what the tablet already has (the order's `waiter_changed` event), never from a
 * new fact. Pure functions over the floor, against the clock they are given. Who is told, once,
 * and what clears it; the words of the notice.
 */

/** A hand-over this old, when the tablet first sees it, is history arriving (a resync): no notice. */
export const STALE_MS = 30 * 60_000;

export interface ReceivedTable {
  tableId: string;
  label: string;
  /** The order the notice opens. */
  orderId: string;
  /** The hand-over event: a new one is a new arrival. */
  eventId: string;
  /** When the hand-over was made (ms). */
  at: number;
  /** First name of who handed it over, or null when the device does not know them. */
  from: string | null;
  /** Dishes that came with it and are still not sent (as the tile counts them). */
  unsent: number;
}

const firstNameOf = (name: string | undefined): string | null => {
  const first = name?.trim().split(/\s+/)[0];
  return first === undefined || first === '' ? null : first;
};

/** The hand-over that gave `staffId` this order, if the latest one did and she did not make it. */
function givenTo(order: Order, staffId: string): OrderEvent | null {
  let latest: OrderEvent | null = null;
  let latestAt = -Infinity;
  for (const event of order.events ?? []) {
    if (event.kind !== 'waiter_changed') continue;
    const when = Date.parse(event.at);
    if (Number.isNaN(when)) continue;
    if (when > latestAt || (when === latestAt && latest !== null && event.id > latest.id)) {
      latest = event;
      latestAt = when;
    }
  }
  if (latest === null || latest.data?.to !== staffId) return null;
  // She took it herself (her own "Cambiar mesero" to her name): nobody handed it over.
  return latest.by === staffId || latest.data.from === staffId ? null : latest;
}

/** Her own tables whose latest hand-over came to her from someone else. */
export function receivedCandidatesOf(floor: Floor, staffId: string): ReceivedTable[] {
  const found: ReceivedTable[] = [];
  for (const { tables } of floor.areas) {
    for (const each of tables) {
      if (holderOf(each) !== staffId) continue;
      for (const order of each.orders) {
        if (order.assigned_to !== staffId) continue;
        const event = givenTo(order, staffId);
        if (event === null) continue;
        const held = new Set(waitingLines(order).map((line) => line.id));
        found.push({
          tableId: each.table.id,
          label: each.table.label,
          orderId: order.id,
          eventId: event.id,
          at: Date.parse(event.at),
          from: firstNameOf(floor.names[event.by]),
          unsent: platesIn(unsentLines(order).filter((line) => !held.has(line.id))),
        });
        break;
      }
    }
  }
  return found;
}

/** What the notice remembers: every hand-over read so far, and the ones still to tap. */
export interface ReceivedMemory {
  /** Hand-over ids read at any reading; null before the first one (nothing is told for it). */
  seen: ReadonlySet<string> | null;
  /** Hand-overs told and not yet opened. */
  pending: ReadonlySet<string>;
}

export const EMPTY_RECEIVED: ReceivedMemory = { seen: null, pending: new Set() };

export interface ReceivedStep {
  /** The tables the notice names and the tiles mark. */
  shown: ReceivedTable[];
  /** Those that arrived at this reading: one chime for all of them. */
  fresh: ReceivedTable[];
  memory: ReceivedMemory;
}

/**
 * One reading of the floor. `candidates` is null while the floor is not read yet, which changes
 * nothing: the first real reading is the baseline, so what was hers at sign-in, and what a resync
 * brings again, never tells. The table she is inside (`inside`) needs no notice.
 */
export function stepReceived(
  memory: ReceivedMemory,
  candidates: readonly ReceivedTable[] | null,
  inside: string | null,
  nowMs: number,
): ReceivedStep {
  if (candidates === null) return { shown: [], fresh: [], memory };
  const ids = candidates.map((each) => each.eventId);
  if (memory.seen === null) {
    return { shown: [], fresh: [], memory: { seen: new Set(ids), pending: new Set() } };
  }
  const seen = memory.seen;
  const pending = new Set<string>();
  const fresh: ReceivedTable[] = [];
  for (const each of candidates) {
    if (each.tableId === inside) continue;
    if (memory.pending.has(each.eventId)) pending.add(each.eventId);
    else if (!seen.has(each.eventId) && nowMs - each.at <= STALE_MS) {
      pending.add(each.eventId);
      fresh.push(each);
    }
  }
  return {
    shown: candidates.filter((each) => pending.has(each.eventId)),
    fresh,
    memory: { seen: new Set([...seen, ...ids]), pending },
  };
}

/**
 * What the notice names: the tables still marked, less those whose notice she tapped. A tap on
 * the notice of several tables only takes the notice away: each tile keeps "te la pasó Ana"
 * until she opens that table.
 */
export function noticeTables(
  shown: readonly ReceivedTable[],
  tapped: ReadonlySet<string>,
): ReceivedTable[] {
  return shown.filter((each) => !tapped.has(each.eventId));
}

/** "Ana te pasó la Mesa 5 · 1 sin enviar", or null when nothing was handed over. */
export function receivedLine(tables: readonly ReceivedTable[]): string | null {
  const [only, ...rest] = tables;
  if (only === undefined) return null;
  const unsent = tables.reduce((sum, each) => sum + each.unsent, 0);
  const givers = new Set(tables.map((each) => each.from));
  const from = givers.size === 1 ? only.from : null;
  const base =
    rest.length === 0
      ? S.pos.receivedNotice.one(from, only.label)
      : S.pos.receivedNotice.many(from, tables.length);
  return unsent > 0 ? `${base} · ${S.pos.unsent(unsent)}` : base;
}
