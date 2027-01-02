import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import {
  KITCHEN_HOURS,
  KITCHEN_SLOW_MIN,
  minutesSince,
  moveStationOf,
  readyIdsOf,
  replacementsAt,
  stationOf,
} from '../../../local/kitchenDocs';
import { partKey, partOf } from '../../../local/comboParts';
import { remadeLine } from '../../../local/corteRemakes';
import { ticketLines } from '../../../local/firstSends';
import {
  countedReadyLines,
  idsOf,
  movesOf,
  readyLineIds,
  readyPartKeys,
  readyRemakeIds,
} from '../../../local/kitchenRecall';
import { liveLineIds } from '../../../local/orderDocs';
import { type Replacements, servedRemakeIds } from '../../../local/remakeReplaces';
import { heldFromKitchen } from '../../../local/pickup';
import { waitingSince } from '../../../local/pickupView';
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
 *
 * #1605 (part 2): a "Rehacer" of a dish already Listo or served is a REHACER of its own on Cocina
 * (#1685); the tile says "En cocina" again, from the Rehacer, until that REHACER has its "Listo",
 * then "Lista para servir" names it (`remake_ids`). The remade dish counts once, as its REHACER.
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
  /**
   * Lines this tablet marked served and has not saved yet (the "Deshacer" window), with the
   * REHACERs (remake ids, #1605) that tap served; a saved tap's ids stay until the floor re-reads.
   */
  served?: ReadonlySet<string> | undefined;
  /**
   * #1573: the staff list with who holds `pos.kitchen`, as Cocina reads it. A "Listo" counts as
   * Cocina counts it (`marksReady`); none known: only the server's `unproven` mark is read.
   */
  kitchen?: KitchenStaff | undefined;
  /**
   * #1649: now on the server's clock, which a take-out's hold is read on; left out: `nowMs`,
   * which is on the server's clock too since TM-2153 (the facts are stamped on it).
   */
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
export interface Ticket {
  orderId: string;
  at: string;
  ids: string[];
  live: OrderLine[];
  unserved: OrderLine[];
  /** #1685: the REHACERs still standing of its unserved dishes a "Rehacer" replaced. */
  remakeIds: string[];
  ready: boolean;
  /**
   * When its wait started (ms): the oldest `sent_at` of its live dishes (the event's time stands
   * in when one is missing); #1605: a REHACER's, its Rehacer.
   */
  sentAt: number;
  /** #1649: when it left the hold of a take-out for later (ms); the wait starts no earlier. */
  since: number | null;
  /** #1712: plates of its unserved dishes, and how many of them are marked done. */
  plates: { ready: number; total: number };
  /** #1916: the ids of its unserved dishes the kitchen has marked done. */
  readyIds: string[];
  /**
   * TM-2309: when the last of its done dishes was marked Listo (ms): the time of the counted
   * `kitchen_ready` events naming them, which are stamped on the server's clock; null: none read.
   */
  readyAt: number | null;
}

/** TM-2309: the latest time of the counted "Listo" events that name one of `ids`, or null. */
function lastReadyAt(
  events: readonly { event: OrderEvent; lineIds: string[] }[],
  ids: ReadonlySet<string>,
): number | null {
  let last: number | null = null;
  for (const { event, lineIds } of events) {
    const names =
      lineIds.some((id) => ids.has(id)) || idsOf(event.data?.remake_ids).some((id) => ids.has(id));
    const time = Date.parse(event.at);
    if (names && !Number.isNaN(time)) last = last === null ? time : Math.max(last, time);
  }
  return last;
}

/** A REHACER of its own (#1605): the remake, the dish it stands for and that part's key. */
interface Remade {
  event: OrderEvent;
  line: OrderLine;
  key: string;
}

/** #1673: the remakes that replaced a dish's first ticket, down the whole chain of REHACERs. */
function chainedRemakes(replaced: Replacements): Set<string> {
  const found = new Set<string>();
  const queue = [...replaced.firstTickets].flatMap((lineId) => replaced.by.get(lineId) ?? []);
  for (let event = queue.pop(); event !== undefined; event = queue.pop()) {
    if (found.has(event.id)) continue;
    found.add(event.id);
    if (replaced.remakes.has(event.id)) queue.push(...(replaced.by.get(event.id) ?? []));
  }
  return found;
}

/**
 * #1605 (part 2): the REHACERs of a kitchen station in the last shift that are tickets of their own
 * (#1685: the dish was Listo or served first, or the remake is of a combo's part) and still stand:
 * no later remake replaced them and no counted `served` names them. Each is "En cocina" until its
 * "Listo", as Cocina lists it. A remake in a chain that replaced a first ticket (#1673) is read
 * through that ticket instead, while the ticket is inside the shift window (Cocina then lists only
 * the REHACER).
 */
function remadeDishes(
  order: Order,
  stations: readonly Station[],
  since: number,
  replaced: Replacements,
  chained: ReadonlySet<string>,
): Remade[] {
  // TODO: #1792 reuse the line map and remake index of `replacementsAt` (work per floor render).
  const served = servedRemakeIds(order);
  const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  // The dishes a ticket of the window names: a chained REHACER of one is read through it.
  const recent = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'sent' || Date.parse(event.at) < since) continue;
    const ids = event.data?.line_ids;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') recent.add(id);
  }
  return (order.events ?? []).flatMap((event) => {
    if (event.kind !== 'line_remade' || Date.parse(event.at) < since) return [];
    if (replaced.remakes.has(event.id) || served.has(event.id)) return [];
    const remade = remadeLine(order, event);
    // A dish nobody sent has nothing to remake (only a modified tablet pushes one).
    if (remade?.sent_at == null) return [];
    if (chained.has(event.id) && recent.has(remade.id)) return [];
    const station = stationOf(event, stations);
    if (station !== null && stations.find((s) => s.id === station)?.kind !== 'kitchen') return [];
    const [liveId] = liveLineIds(order, [remade.id]);
    const line = liveId === undefined ? undefined : byId.get(liveId);
    // A dish taken off after its Rehacer: the kitchen waits for nothing.
    if (line === undefined || line.void != null) return [];
    return [{ event, line, key: partKey(line.id, partOf(line, station)) }];
  });
}

/**
 * The tickets of a kitchen station sent in the last shift that still stand on the order and have
 * a dish not yet served (the tile's and the chip's business).
 */
export function waitingTickets(
  orders: readonly Order[],
  nowMs: number,
  { stations: known, served: held, kitchen, serverNowMs }: KitchenWaitOptions,
): Ticket[] {
  const since = nowMs - KITCHEN_HOURS * 3600_000;
  const stations = known ?? [];
  const found: Ticket[] = [];
  for (const order of orders) {
    // #1649: held dishes are not in the kitchen yet (the tile says "Programado").
    if (heldFromKitchen(order, serverNowMs ?? nowMs)) continue;
    // #1725: each station's part of a combo is ready on its own (Cocina's dish, not Barra's drink).
    const parts = readyPartKeys(order, kitchen ?? NOBODY);
    // #1673: a dish a "Rehacer" replaced is never in a "Listo" `line_ids`: it is ready once the
    // REHACER that replaced it (the last of its chain) is, as Cocina shows it.
    const replaced = replacementsAt(order, kitchen ?? NOBODY, stations, nowMs);
    const readyRemakes = readyRemakeIds(order, kitchen ?? NOBODY);
    const chained = chainedRemakes(replaced);
    // The REHACERs still standing of the chain that replaced a dish's first ticket.
    const chainOf = (lineId: string): string[] =>
      (replaced.standing.get(lineId) ?? []).filter((remakeId) => chained.has(remakeId));
    const chainReady = (lineId: string): boolean => {
      const heads = chainOf(lineId);
      return heads.length > 0 && heads.every((remakeId) => readyRemakes.has(remakeId));
    };
    const served = namedIds(order, 'served');
    const moves = movesOf(order, kitchen ?? NOBODY);
    const readyEvents = countedReadyLines(order, kitchen ?? NOBODY);
    // #1605: this tablet's own "Lista para servir" not saved yet serves the REHACERs it names (by
    // remake id: a Rehacer made after that tap is not served by it).
    const remade = remadeDishes(order, stations, since, replaced, chained).filter(
      ({ event }) => held?.has(event.id) !== true,
    );
    const remadeKeys = new Set(remade.map(({ key }) => key));
    const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
    // TM-2126: a dish two tablets sent waits once, on its station's earliest send.
    const drawn = ticketLines(order, (event) => stationOf(event, stations));
    for (const event of order.events ?? []) {
      if (event.kind !== 'sent' || Date.parse(event.at) < since) continue;
      // A bar (or any station not of kind kitchen) does not hold the tile up (#1543).
      // TODO: #1545 a station's own "uses its Cocina screen" setting, in place of its kind.
      const station = stationOf(event, stations);
      if (station !== null && stations.find((s) => s.id === station)?.kind !== 'kitchen') continue;
      // #1811: a dish "Pasar a…" moved to another station is no longer this ticket's.
      // TODO: #1819 a dish moved to a kitchen station (from a bar or another kitchen) holds the
      // tile up there too, and gets #1916's "Listo para llevar" once done there.
      const ids = (drawn.get(event.id) ?? []).filter((id) => {
        const move = moves.get(id);
        return move === undefined || moveStationOf(move, stations) === station;
      });
      if (ids.length === 0) continue;
      const keyOf = (id: string): string => {
        const line = byId.get(id);
        return partKey(id, line === undefined ? null : partOf(line, station));
      };
      const readyHere = (id: string): boolean => {
        if (replaced.firstTickets.has(id) && chainReady(id)) return true;
        return parts.has(keyOf(id));
      };
      const ready = { has: readyHere };
      const live = [...liveLineIds(order, ids)]
        .map((id) => byId.get(id))
        .filter((line): line is OrderLine => line !== undefined && line.void == null);
      // Nothing of this ticket stands on the order any more: the kitchen waits for nothing.
      if (live.length === 0) continue;
      const unserved = live.filter(
        (line) =>
          !served.has(line.id) &&
          held?.has(line.id) !== true &&
          // #1605: a dish done here and remade since is its REHACER's (counted once, below).
          !(remadeKeys.has(keyOf(line.id)) && readyHere(line.id)),
      );
      // Every dish of it went to the table: the tile is done with it.
      if (unserved.length === 0) continue;
      found.push({
        orderId: order.id,
        at: event.at,
        ids,
        live,
        unserved,
        remakeIds: unserved.flatMap((line) =>
          replaced.firstTickets.has(line.id) && chainReady(line.id) ? chainOf(line.id) : [],
        ),
        // TM-1960: a voided dish is never marked ready: the live ones are what the tile waits for.
        ready: readyIdsOf(order, ids).every((id) => ready.has(id)),
        // The line's own `sent_at` is the truth; the event's time stands in when it is missing.
        sentAt: live.reduce(
          (least, line) => Math.min(least, Date.parse(line.sent_at ?? event.at)),
          Date.parse(event.at),
        ),
        since: order.pickup_at == null ? null : Date.parse(waitingSince(order, event.at)),
        plates: unserved.reduce(
          (sum, line) => ({
            ready: sum.ready + (ready.has(line.id) ? platesOf(line) : 0),
            total: sum.total + platesOf(line),
          }),
          { ready: 0, total: 0 },
        ),
        readyIds: unserved.filter((line) => ready.has(line.id)).map((line) => line.id),
        readyAt: lastReadyAt(
          readyEvents,
          new Set([
            ...unserved.filter((line) => ready.has(line.id)).map((line) => line.id),
            ...unserved.flatMap((line) =>
              replaced.firstTickets.has(line.id) && chainReady(line.id) ? chainOf(line.id) : [],
            ),
          ]),
        ),
      });
    }
    for (const { event, line } of remade) {
      const ready = readyRemakes.has(event.id);
      found.push({
        orderId: order.id,
        at: event.at,
        ids: [line.id],
        live: [line],
        unserved: [line],
        remakeIds: [event.id],
        ready,
        sentAt: Date.parse(event.at),
        since: order.pickup_at == null ? null : Date.parse(waitingSince(order, event.at)),
        plates: { ready: ready ? platesOf(line) : 0, total: platesOf(line) },
        readyIds: ready ? [line.id] : [],
        readyAt: ready ? lastReadyAt(readyEvents, new Set([event.id])) : null,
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
    const serverNow = options.serverNowMs ?? nowMs;
    const held = orders.some(
      (order) =>
        heldFromKitchen(order, serverNow) && (order.lines ?? []).some((l) => l.sent_at != null),
    );
    return held ? { state: 'held' } : null;
  }
  let oldest: number | null = null;
  for (const ticket of tickets) {
    if (ticket.ready) continue;
    const { sentAt } = ticket;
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
 * TM-1963 (proposed, recommended default, waiter loop r85): how many plates of the dishes sent to
 * a kitchen station the kitchen has not marked done yet and nobody served or voided. The Cobrar
 * sheet says it; it blocks nothing.
 */
export function kitchenMissingOf(
  orders: readonly Order[],
  nowMs: number,
  options: KitchenWaitOptions = {},
): number {
  return waitingTickets(orders, nowMs, options).reduce(
    (sum, ticket) => sum + ticket.plates.total - ticket.plates.ready,
    0,
  );
}

/**
 * #1916: the dishes on these orders that the kitchen marked done and nobody has served yet, by
 * line id: what the order screen marks "Listo para llevar". The same facts the tile counts
 * ("1 de 3 listos"), so a line and a tile always agree. A dish remade and not yet done again is
 * not in it.
 */
export function readyLineIdsOf(
  orders: readonly Order[],
  nowMs: number,
  options: KitchenWaitOptions = {},
): Set<string> {
  const yes = new Set<string>();
  const no = new Set<string>();
  for (const ticket of waitingTickets(orders, nowMs, options)) {
    const done = new Set(ticket.readyIds);
    for (const line of ticket.unserved) (done.has(line.id) ? yes : no).add(line.id);
  }
  for (const id of no) yes.delete(id);
  return yes;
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
