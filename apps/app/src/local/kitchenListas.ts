import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { tableAllergyOf } from '@tamal/tickets';
import type { KitchenStaff } from '../modules/pos/order/allergy';
import { partLine, partOf } from './comboParts';
import { remadeLine } from './corteRemakes';
import { ticketLines } from './firstSends';
import {
  allVoided,
  KITCHEN_HOURS,
  readyIdsOf,
  kitchenLineView,
  type KitchenLineView,
  moveStationOf,
  replacementsAt,
  stationOf,
} from './kitchenDocs';
import { countedReady, countedReadyLines, idsOf, movesOf } from './kitchenRecall';
import { liveLineIds } from './orderDocs';
import { heldFromKitchen } from './pickup';

/**
 * #1658 (proposed, recommended default, waiter loop r20): Cocina's "Listas". The station's tickets
 * marked "Listo" in the last `LISTAS_MINUTES`, newest first, each with the "Listo" events that
 * cleared it, which "Volver a cocina" names (`recordKitchenRecalled`). It reads the same facts as
 * the pending list (`kitchenTickets`), so a ticket is never on both (a cancelled order's tickets
 * are on neither once marked Listo: nothing to take back). #1673: a ticket a "Rehacer" replaced
 * while it was open is here too, struck, from the replacing remake on, with nothing to take back.
 * Nothing here reads a clock but the one it is given.
 */

/** How far back "Listas" reaches: a slip of the thumb is noticed well within it. */
export const LISTAS_MINUTES = 15;

export interface ReadyTicketView {
  /** The order and the `sent` (or `line_remade`) event: the same key as on the pending list. */
  key: string;
  orderId: string;
  order: Pick<Order, 'channel' | 'table_label' | 'name' | 'folio'>;
  stationId: string;
  /** When "Enviar" was tapped (ISO): where the ticket goes back in the pending list. */
  sentAt: string;
  /** The latest "Listo" that cleared it (ISO): "lista hace 2 min". */
  readyAt: string;
  /** The counted "Listo" events naming the ticket: what "Volver a cocina" takes back. */
  eventIds: string[];
  lines: KitchenLineView[];
  /** A REHACER ticket (#1597). */
  remake: boolean;
  /**
   * #1673: a "Rehacer" replaced the ticket while it was open and no "Listo" cleared any of it:
   * struck, "REEMPLAZADO · ver REHACER", nothing to take back (`eventIds` is empty).
   */
  replaced: boolean;
  /** TM-1960: every dish of the ticket was voided: cleared with "Quitar", it reads "Anulada". */
  voided: boolean;
}

/**
 * Each id a counted "Listo" names, with the events naming it: its `remake_ids`, or (#1712) the
 * `line_ids` it still marks ready (`countedReadyLines`: not a dish a recall took back from it).
 */
function coverOf(marks: readonly { event: OrderEvent; ids: readonly string[] }[]) {
  const cover = new Map<string, OrderEvent[]>();
  for (const { event, ids } of marks) {
    for (const id of ids) {
      const naming = cover.get(id);
      if (naming === undefined) cover.set(id, [event]);
      else naming.push(event);
    }
  }
  return cover;
}

/**
 * The row of a ticket the `covering` "Listo" events cleared and the `replacing` remakes replaced
 * (#1673), or null when the latest of them was too long ago.
 */
function rowOf(
  base: Omit<ReadyTicketView, 'readyAt' | 'eventIds' | 'replaced'>,
  covering: readonly OrderEvent[],
  replacing: readonly OrderEvent[],
  since: number,
): ReadyTicketView | null {
  const unique = [...new Map(covering.map((e) => [e.id, e] as const)).values()];
  const all = [...unique, ...replacing];
  if (all.length === 0) return null;
  const readyAt = all.map((e) => e.at).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
  if (Date.parse(readyAt) < since) return null;
  const eventIds = unique.map((e) => e.id).sort();
  return {
    ...base,
    readyAt,
    eventIds,
    replaced: eventIds.length === 0,
    voided: eventIds.length > 0 && base.voided,
  };
}

export function readyTickets(
  orders: readonly Order[],
  stations: readonly Station[],
  stationId: string,
  nowMs: number,
  kitchen: KitchenStaff,
  weightItems: ReadonlySet<string> = new Set(),
  /** #1649: now on the server's clock (`onServerClock(now)`), which a hold on the kitchen reads. */
  serverNowMs: number = nowMs,
  /** #1915: how far back a "Listo" counts; "Listas" keeps its own 15 minutes. */
  windowMinutes: number = LISTAS_MINUTES,
): ReadyTicketView[] {
  const sentSince = nowMs - KITCHEN_HOURS * 3600_000;
  const since = nowMs - windowMinutes * 60_000;
  const found: ReadyTicketView[] = [];
  for (const order of orders) {
    // A cancelled order is never cooked again: nothing to take back.
    if (order.status === 'cancelled') continue;
    // #1649: a take-out for later is off every list while held (a "Rehacer" meanwhile strikes a
    // ticket the kitchen never had).
    if (heldFromKitchen(order, serverNowMs)) continue;
    const counted = countedReady(order, kitchen);
    // #1673: a ticket a "Rehacer" replaced is off the pending list too, so it is here, struck.
    const replaced = replacementsAt(order, kitchen, stations, nowMs);
    if (counted.length === 0 && replaced.by.size === 0) continue;
    // #1725: only the "Listo" of this station's part of a combo (Barra's drink is not Cocina's).
    const parted = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
    const samePart = (id: string, station: unknown): boolean => {
      const line = parted.get(id);
      return line === undefined || partOf(line, station) === partOf(line, stationId);
    };
    const byLine = coverOf(
      countedReadyLines(order, kitchen).map(({ event, lineIds }) => ({
        event,
        ids: lineIds.filter((id) => samePart(id, event.data?.station_id)),
      })),
    );
    const byRemake = coverOf(
      counted.map((event) => ({ event, ids: idsOf(event.data?.remake_ids) })),
    );
    const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
    // #1775: a done dish of a table with an allergy still says it, as on its ticket.
    const table = tableAllergyOf(order);
    // #1811: a dish moved to another station is off this station's ticket, and on that station's
    // "Listas" as a ticket of its own once its "Listo" there clears it.
    const moves = movesOf(order, kitchen);
    const here = (id: string) => {
      const move = moves.get(id);
      return move === undefined || move.stationId === stationId;
    };
    const sentHere = new Set<string>();
    const drawn = ticketLines(order, (event) => stationOf(event, stations));
    for (const event of order.events ?? []) {
      if (Date.parse(event.at) < sentSince || stationOf(event, stations) !== stationId) continue;
      const base = { key: `${order.id}:${event.id}`, orderId: order.id, order, stationId };
      if (event.kind === 'sent') {
        for (const id of idsOf(event.data?.line_ids)) sentHere.add(id);
        // TM-2126: only the dishes this send drew (its station's earliest send of each).
        const ids = (drawn.get(event.id) ?? []).filter(here);
        const gone = (id: string) => byLine.has(id) || replaced.firstTickets.has(id);
        // TM-1960: a voided dish is not waited for while another dish of the ticket is live.
        const named = new Set(readyIdsOf(order, ids));
        if (ids.length === 0 || !ids.filter((id) => named.has(id)).every(gone)) continue;
        const shown = [...liveLineIds(order, ids)]
          .map((id) => byId.get(id))
          .filter((line): line is OrderLine => line !== undefined);
        if (shown.length === 0) continue;
        const lines = shown.map((line) => {
          const struck = replaced.firstTickets.has(line.id);
          // #1712: the "Listo" events marking each dish, which its own "Volver a cocina" names.
          const doneBy = struck ? [] : [...new Set((byLine.get(line.id) ?? []).map((e) => e.id))];
          return {
            ...kitchenLineView(partLine(line, stationId, stations), weightItems, table),
            replaced: struck,
            done: doneBy.length > 0,
            doneBy,
          };
        });
        const covering = ids.flatMap((id) => byLine.get(id) ?? []);
        const replacing = ids.flatMap((id) => replaced.by.get(id) ?? []);
        // TM-1960: "anulada" only when every dish was voided before the first "Listo": dishes
        // cooked and voided after it were made.
        const firstReady = Math.min(...covering.map((e) => Date.parse(e.at)));
        const voided =
          allVoided(lines) &&
          shown.every((line) => line.void == null || Date.parse(line.void.at) <= firstReady);
        const head = { ...base, sentAt: event.at, lines, remake: false, voided };
        const row = rowOf(head, covering, replacing, since);
        if (row !== null) found.push(row);
      } else if (event.kind === 'line_remade') {
        const remade = remadeLine(order, event);
        // #1831: what is left of the dish (a change's new line), as its REHACER ticket shows it.
        const left = remade?.void == null ? undefined : [...liveLineIds(order, [remade.id])][0];
        const line = order.lines?.find((each) => each.id === left) ?? remade;
        if (line?.sent_at == null) continue;
        const struck = replaced.remakes.has(event.id);
        const lines = [
          {
            ...kitchenLineView(partLine(line, stationId, stations), weightItems, table),
            replaced: struck,
          },
        ];
        const covering = byRemake.get(event.id) ?? [];
        const replacing = struck ? (replaced.by.get(event.id) ?? []) : [];
        const head = { ...base, sentAt: event.at, lines, remake: true, voided: false };
        const row = rowOf(head, covering, replacing, since);
        if (row !== null) found.push(row);
      }
    }
    for (const [lineId, move] of moves) {
      if (moveStationOf(move, stations) !== stationId) continue;
      if (move.stationId === stationId && sentHere.has(lineId)) continue;
      const moved = byId.get(lineId);
      if (moved?.sent_at == null || Date.parse(moved.sent_at) < sentSince) continue;
      // A part void after the move: the rest of the dish stands on a line of its own (#1302), as
      // on its Cocina ticket; the "Listo" still names the moved line's id.
      const [shownId] = liveLineIds(order, [lineId]);
      const line = (shownId === undefined ? undefined : byId.get(shownId)) ?? moved;
      const covering = byLine.get(lineId) ?? [];
      const replacing = replaced.by.get(lineId) ?? [];
      if (covering.length === 0 && !replaced.firstTickets.has(lineId)) continue;
      const struck = replaced.firstTickets.has(lineId);
      const doneBy = struck ? [] : [...new Set(covering.map((e) => e.id))];
      const lines = [
        {
          ...kitchenLineView(line, weightItems, table),
          replaced: struck,
          done: doneBy.length > 0,
          doneBy,
        },
      ];
      // TM-1960: as on a sent ticket, "anulada" only when the dish was voided before its "Listo".
      const firstReady = Math.min(...covering.map((e) => Date.parse(e.at)));
      const voided =
        allVoided(lines) && (line.void == null || Date.parse(line.void.at) <= firstReady);
      const head = {
        key: `${order.id}:${move.eventId}`,
        orderId: order.id,
        order,
        stationId,
        sentAt: moved.sent_at,
        lines,
        remake: false,
        voided,
      };
      const row = rowOf(head, covering, replacing, since);
      if (row !== null) found.push(row);
    }
  }
  return found.sort((a, b) => b.readyAt.localeCompare(a.readyAt) || a.key.localeCompare(b.key));
}
