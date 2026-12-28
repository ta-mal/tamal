import type { Order, OrderLine, Station } from '@tamal/api-client';
import {
  KITCHEN_HOURS,
  KITCHEN_SLOW_MIN,
  minutesSince,
  moveStationOf,
  replacementsAt,
  stationOf,
} from '../../../local/kitchenDocs';
import { partKey, partOf } from '../../../local/comboParts';
import { movesOf, readyLineIds, readyPartKeys } from '../../../local/kitchenRecall';
import { liveLineIds } from '../../../local/orderDocs';
import { heldFromKitchen } from '../../../local/pickup';
import { waitingSince } from '../../../local/pickupView';
import { onServerClock } from '../../../local/serverClock';
import { isProven, type KitchenStaff, vouchedIds } from '../order/allergy';
import { platesOf } from '../order/lines';

/**
 * #1541: what a table's tile says about its food. The clock of a table with food in the kitchen
 * counts from when the oldest dish still not marked "Listo" was sent, not from when the table
 * opened; once the kitchen has marked every sent dish the tile says so instead. It reads the
 * same facts as the Cocina screen (the order's `sent` and `kitchen_ready` events), so a tile and
 * a ticket always agree. Nothing here reads a clock but the one it is given.
 *
 * #1543 (proposed): a dish a waiter marked served (a `served` event, set once) no longer counts,
 * so the chip clears and the tile shows the time open again; a dish sent later starts the clock
 * again. Only tickets of stations of kind kitchen count: nothing says whether a station's
 * Cocina screen is in use, and a bar is the station whose drinks nobody marks "Listo".
 */

export { KITCHEN_SLOW_MIN };

export type KitchenWait =
  /**
   * Food is in the kitchen: whole minutes since the oldest dish still waiting was sent. #1712:
   * `done`, only while some but not all of the dishes waiting to be served are marked done, in
   * plates ("2 de 3 listos").
   */
  | { state: 'waiting'; minutes: number; slow: boolean; done?: { ready: number; total: number } }
  /** Every dish that was sent has its "Listo". */
  | { state: 'ready' }
  /** #1649: a take-out for later: sent, held from the kitchen until 15 minutes before pickup. */
  | { state: 'held' };

export interface KitchenWaitOptions {
  /** The location's stations; none known: every ticket counts, as before #1543. */
  stations?: readonly Station[] | undefined;
  /** Lines this tablet marked served and has not saved yet (the "Deshacer" window). */
  served?: ReadonlySet<string> | undefined;
  /**
   * #1573: the staff list with who holds `pos.kitchen`, as Cocina reads it. A "Listo" counts as
   * Cocina counts it (`marksReady`); none known: only the server's `unproven` mark is read.
   */
  kitchen?: KitchenStaff | undefined;
  /** #1649: now on the server's clock, which a take-out's hold is read on; left out: converted. */
  serverNowMs?: number | undefined;
}

const NOBODY: KitchenStaff = new Map();

/**
 * The ids the events of `kind` name on this order (`kitchen_ready` or `served`). A "Listo" only
 * from whom Cocina takes one (#1573, #1575: `marksReady`), so a tile and a ticket agree; a
 * `served` only when the server proved it or a manager vouched for it (#1580).
 */
function namedIds(
  order: Order,
  kind: 'kitchen_ready' | 'served',
  kitchen: KitchenStaff = NOBODY,
): Set<string> {
  // #1658: a "Listo" taken back with "Volver a cocina" clears nothing, as on Cocina.
  if (kind === 'kitchen_ready') return readyLineIds(order, kitchen);
  const found = new Set<string>();
  const vouched = vouchedIds(order);
  for (const event of order.events ?? []) {
    if (event.kind !== kind) continue;
    // #1580: a `served` the server marked counts no more than a marked "Listo", until vouched.
    if (!isProven(event, vouched)) continue;
    const ids = event.data?.line_ids;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') found.add(id);
  }
  return found;
}

/** A sent ticket the tile waits for: its ids, its live lines and which of them are unserved. */
interface Ticket {
  orderId: string;
  at: string;
  ids: string[];
  live: OrderLine[];
  unserved: OrderLine[];
  /** #1685: the REHACERs still standing of its unserved dishes a "Rehacer" replaced. */
  remakeIds: string[];
  ready: boolean;
  /** #1649: when it left the hold of a take-out for later (ms); the wait starts no earlier. */
  since: number | null;
  /** #1712: plates of its unserved dishes, and how many of them are marked done. */
  plates: { ready: number; total: number };
}

/**
 * The tickets of a kitchen station sent in the last shift that still stand on the order and have
 * a dish not yet served (the tile's and the chip's business).
 */
function waitingTickets(
  orders: readonly Order[],
  nowMs: number,
  { stations: known, served: held, kitchen, serverNowMs }: KitchenWaitOptions,
): Ticket[] {
  const since = nowMs - KITCHEN_HOURS * 3600_000;
  const stations = known ?? [];
  const found: Ticket[] = [];
  for (const order of orders) {
    // #1649: held dishes are not in the kitchen yet (the tile says "Programado").
    if (heldFromKitchen(order, serverNowMs ?? onServerClock(nowMs))) continue;
    // #1725: each station's part of a combo is ready on its own (Cocina's dish, not Barra's drink).
    const parts = readyPartKeys(order, kitchen ?? NOBODY);
    // #1673: a dish a "Rehacer" replaced is never in a "Listo" `line_ids`: it is ready once the
    // REHACER that replaced it (the last of its chain) is, as Cocina shows it.
    const replaced = replacementsAt(order, kitchen ?? NOBODY, stations, nowMs);
    const served = namedIds(order, 'served');
    const moves = movesOf(order, kitchen ?? NOBODY);
    const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
    for (const event of order.events ?? []) {
      if (event.kind !== 'sent' || Date.parse(event.at) < since) continue;
      // A bar (or any station not of kind kitchen) does not hold the tile up (#1543).
      // TODO: #1545 a station's own "uses its Cocina screen" setting, in place of its kind.
      const station = stationOf(event, stations);
      if (station !== null && stations.find((s) => s.id === station)?.kind !== 'kitchen') continue;
      const listed = event.data?.line_ids;
      // #1811: a dish "Pasar a…" moved to another station is no longer this ticket's.
      // TODO: #1819 a dish moved from a bar to a kitchen station holds the tile up too.
      const ids = Array.isArray(listed)
        ? listed.filter((id): id is string => {
            if (typeof id !== 'string') return false;
            const move = moves.get(id);
            return move === undefined || moveStationOf(move, stations) === station;
          })
        : [];
      if (ids.length === 0) continue;
      const readyHere = (id: string): boolean => {
        if (replaced.ready.has(id)) return true;
        const line = byId.get(id);
        return parts.has(partKey(id, line === undefined ? null : partOf(line, station)));
      };
      const ready = { has: readyHere };
      const live = [...liveLineIds(order, ids)]
        .map((id) => byId.get(id))
        .filter((line): line is OrderLine => line !== undefined && line.void == null);
      // Nothing of this ticket stands on the order any more: the kitchen waits for nothing.
      if (live.length === 0) continue;
      const unserved = live.filter((line) => !served.has(line.id) && held?.has(line.id) !== true);
      // Every dish of it went to the table: the tile is done with it.
      if (unserved.length === 0) continue;
      found.push({
        orderId: order.id,
        at: event.at,
        ids,
        live,
        unserved,
        remakeIds: unserved.flatMap((line) =>
          replaced.ready.has(line.id) ? (replaced.standing.get(line.id) ?? []) : [],
        ),
        ready: ids.every((id) => ready.has(id)),
        since: order.pickup_at == null ? null : Date.parse(waitingSince(order, event.at)),
        plates: unserved.reduce(
          (sum, line) => ({
            ready: sum.ready + (ready.has(line.id) ? platesOf(line) : 0),
            total: sum.total + platesOf(line),
          }),
          { ready: 0, total: 0 },
        ),
      });
    }
  }
  return found;
}

/**
 * The kitchen's state for the orders of one table, or null when no dish is out (nothing sent, or
 * what was sent is voided, served or older than a shift, which Cocina no longer lists either).
 */
export function kitchenWaitOf(
  orders: readonly Order[],
  nowMs: number,
  options: KitchenWaitOptions = {},
): KitchenWait | null {
  const tickets = waitingTickets(orders, nowMs, options);
  if (tickets.length === 0) {
    // #1649: nothing in the kitchen, but dishes held for later: "Programado".
    const serverNow = options.serverNowMs ?? onServerClock(nowMs);
    const held = orders.some(
      (order) =>
        heldFromKitchen(order, serverNow) && (order.lines ?? []).some((l) => l.sent_at != null),
    );
    return held ? { state: 'held' } : null;
  }
  let oldest: number | null = null;
  for (const ticket of tickets) {
    if (ticket.ready) continue;
    // The line's own `sent_at` is the truth; the event's time stands in when it is missing.
    const sentAt = ticket.live.reduce(
      (least, line) => Math.min(least, Date.parse(line.sent_at ?? ticket.at)),
      Date.parse(ticket.at),
    );
    // #1649: a dish held for later waits from when it left the hold, never from its Enviar.
    if (ticket.since !== null) {
      oldest = oldest === null ? ticket.since : Math.min(oldest, ticket.since);
      continue;
    }
    oldest = oldest === null ? sentAt : Math.min(oldest, sentAt);
  }
  if (oldest === null) return { state: 'ready' };
  const minutes = minutesSince(new Date(oldest).toISOString(), nowMs);
  const waiting = { state: 'waiting', minutes, slow: minutes >= KITCHEN_SLOW_MIN } as const;
  // #1712: "2 de 3 listos" while the cook has marked some dishes, not all.
  const ready = tickets.reduce((sum, ticket) => sum + ticket.plates.ready, 0);
  const total = tickets.reduce((sum, ticket) => sum + ticket.plates.total, 0);
  return ready > 0 && ready < total ? { ...waiting, done: { ready, total } } : waiting;
}

/**
 * What one tap on "Lista para servir" marks served: per order of the table, the dishes the chip
 * stands for. Empty unless the tile shows the chip (every counted dish is ready). #1685: with the
 * REHACERs it serves of a dish a "Rehacer" replaced (`remakeIds`, only when there are some), so
 * the `served` says it served them and not the first ticket they replaced.
 */
export function servedTargets(
  orders: readonly Order[],
  nowMs: number,
  stations: readonly Station[],
  kitchen?: KitchenStaff,
): { orderId: string; lineIds: string[]; remakeIds?: string[] }[] {
  const tickets = waitingTickets(orders, nowMs, { stations, kitchen });
  if (tickets.length === 0 || tickets.some((ticket) => !ticket.ready)) return [];
  const byOrder = new Map<string, { lines: Set<string>; remakes: Set<string> }>();
  for (const ticket of tickets) {
    const ids = byOrder.get(ticket.orderId) ?? { lines: new Set(), remakes: new Set() };
    for (const line of ticket.unserved) ids.lines.add(line.id);
    for (const remakeId of ticket.remakeIds) ids.remakes.add(remakeId);
    byOrder.set(ticket.orderId, ids);
  }
  return [...byOrder].map(([orderId, { lines, remakes }]) =>
    remakes.size === 0
      ? { orderId, lineIds: [...lines] }
      : { orderId, lineIds: [...lines], remakeIds: [...remakes] },
  );
}
