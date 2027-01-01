import type { Order, Station } from '@tamal/api-client';
import {
  allergyClearTicket,
  allergyParts,
  tableAllergyCorrectionsOf,
  type TicketContext,
} from '@tamal/tickets';
import type { PrintJob } from '../print/queue';
import { stationOf } from './kitchenDocs';

/**
 * TM-2089: the stations that already received a dish of the order (where a `sent` event went):
 * each is told by a correction slip that a table allergy was taken off. One id each, in order.
 */
export function stationsToTell(
  order: Pick<Order, 'events'>,
  stations: readonly Station[],
): string[] {
  const found: string[] = [];
  for (const event of order.events ?? []) {
    if (event.kind !== 'sent') continue;
    const id = stationOf(event, stations);
    if (id !== null && !found.includes(id)) found.push(id);
  }
  return found;
}

/** TM-2089: the correction slip of one clear for one station, or null when it is not on the order. */
export function allergyClearJob(
  order: Order,
  eventId: string,
  station: Station,
  context: TicketContext,
): PrintJob | null {
  const event = (order.events ?? []).find(
    (e) => e.id === eventId && e.kind === 'table_allergy_cleared',
  );
  if (event === undefined) return null;
  const listed: unknown = event.data?.allergens;
  const taken = Array.isArray(listed)
    ? (listed as unknown[]).filter((c): c is string => typeof c === 'string')
    : [];
  // What the order says was taken off now, within what this clear takes off: an allergen another
  // mark it did not name still shows is never "SIN ALERGIA". Nothing left: no slip.
  const told = tableAllergyCorrectionsOf(order);
  const allergens = taken.filter((code) => told.allergens.includes(code));
  const toldWords = new Set(told.others.map((w) => w.toLowerCase()));
  const others = allergyParts(event.note).filter((w) => toldWords.has(w.toLowerCase()));
  if (allergens.length === 0 && others.length === 0) return null;
  return {
    id: `${order.id}:${station.id}:allergy-clear:${eventId}`,
    stationId: station.id,
    stationName: station.name,
    ticket: allergyClearTicket({
      order,
      station,
      clear: { allergens, others },
      authorizedBy: event.authorized_by ?? null,
      sentAt: event.at,
      context,
    }),
  };
}
