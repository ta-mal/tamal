import type { Order, OrderEvent } from '@tamal/api-client';
import { instantUs } from './copyOf';

/**
 * TM-2126 (waiter loop r122): one ticket per dish, however many tablets tapped "Enviar".
 *
 * Two tablets that tap "Enviar" on one table before either pulls the other's send leave two
 * `sent` events naming one dish (events are a union by id), while the line's `sent_at` and
 * `round_id` are set once: the earliest stands. At each station a dish is drawn by the earliest
 * `sent` event of that station naming it (its own `at` to the microsecond, then the smaller id),
 * the send the line keeps. A later event draws only what no earlier event of its station named;
 * one whose dishes were all named draws nothing: no ticket, no "Adición", no print. Another
 * station's event is its own (a combo's drink at Barra, #1725). Every screen and printer that
 * makes a kitchen ticket from `sent` events reads it: Cocina and Barra, Listas, the table's tile,
 * "Reimprimir comanda" and a held ticket printed at its time. The server's twin is
 * `tamal_pos_core.kitchen_tickets`, held to this by `vectors/kitchen_tickets.json`.
 */

/** When a send happened, to the microsecond; a time that cannot be read is after every other. */
const sendUs = (event: Pick<OrderEvent, 'at'>): number => {
  const read = instantUs(event.at);
  return Number.isNaN(read) ? Infinity : read;
};

/** Sends oldest first: by instant to the microsecond, then by id (the server's order). */
export function bySend(a: Pick<OrderEvent, 'at' | 'id'>, b: Pick<OrderEvent, 'at' | 'id'>): number {
  const at = sendUs(a);
  const other = sendUs(b);
  if (at !== other) return at < other ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Every `sent` event of `order` (by id) with the dishes its ticket draws, in the order the event
 * names them; an empty list draws no ticket. `stationOf` says which station an event is for (the
 * screens: `kitchenDocs.stationOf`).
 */
export function ticketLines(
  order: Pick<Order, 'events'>,
  stationOf: (event: OrderEvent) => string | null,
): Map<string, string[]> {
  const sends = (order.events ?? []).filter((event) => event.kind === 'sent').sort(bySend);
  const named = new Map<string | null, Set<string>>();
  const drawn = new Map<string, string[]>();
  for (const event of sends) {
    const station = stationOf(event);
    const seen = named.get(station) ?? new Set<string>();
    named.set(station, seen);
    const listed: unknown = event.data?.line_ids;
    const fresh: string[] = [];
    if (Array.isArray(listed)) {
      for (const id of listed) {
        if (typeof id !== 'string' || seen.has(id)) continue;
        seen.add(id);
        fresh.push(id);
      }
    }
    drawn.set(event.id, fresh);
  }
  return drawn;
}
