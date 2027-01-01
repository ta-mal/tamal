import type { Order, Station } from '@tamal/api-client';
import { bySend, ticketLines } from '../../../local/firstSends';
import { stationOf } from '../../../local/kitchenDocs';
import { changeOf, liveLineIds } from '../../../local/orderDocs';

/** The last kitchen ticket a station got for an order: what "Reimprimir comanda" copies. */
export interface LastTicket {
  stationId: string;
  stationName: string;
}

/**
 * One entry per station that had a dish cancelled after it was sent (#1036): "Reimprimir
 * cancelación" copies its last cancellation ticket. A dish with no station was cooked where
 * "enviar" sent it: the first kitchen station, else the first.
 */
export function lastVoidTickets(order: Order | null, stations: readonly Station[]): LastTicket[] {
  if (order === null) return [];
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  const found = new Set<string>();
  for (const line of order.lines ?? []) {
    if (line.void == null || line.sent_at == null || line.void.reason_code === 'not_sent') continue;
    // #1831: a change of extras cancels nothing: the dish stays, with other extras.
    if (changeOf(order, line) !== undefined) continue;
    const id = stations.find((s) => s.id === line.station_id)?.id ?? fallback?.id;
    if (id !== undefined) found.add(id);
  }
  const rank = { kitchen: 0, bar: 1, other: 2 };
  return stations
    .filter((s) => found.has(s.id))
    .sort((a, b) => rank[a.kind] - rank[b.kind])
    .map((s) => ({ stationId: s.id, stationName: s.name }));
}

/** TM-2272: a station's ticket of one round, as its header's "Reimprimir comanda" copies it. */
export interface RoundTicket extends LastTicket {
  /** The `sent` event of that station in that round. */
  sentEventId: string;
}

/**
 * The tickets a round drew (design 5.8): for each station, the `sent` event whose dishes are in
 * `roundLineIds` and still count (not voided, not replaced), kitchen first. A station the device
 * no longer knows is left out.
 */
export function roundTickets(
  order: Order | null,
  stations: readonly Station[],
  roundLineIds: readonly string[],
): RoundTicket[] {
  if (order === null) return [];
  const inRound = new Set(roundLineIds);
  const live = new Set(
    (order.lines ?? [])
      .filter((line) => line.void == null && line.superseded_by == null)
      .map((line) => line.id),
  );
  const drawn = ticketLines(order, (e) => stationOf(e, stations));
  const rank = { kitchen: 0, bar: 1, other: 2 };
  const found: RoundTicket[] = [];
  for (const station of stations) {
    const event = [...(order.events ?? [])]
      .filter(
        (e) =>
          e.kind === 'sent' &&
          e.data?.station_id === station.id &&
          // #1302: a dish part-voided since stands as the line that holds the rest.
          [...liveLineIds(order, drawn.get(e.id) ?? [])].some(
            (id) => inRound.has(id) && live.has(id),
          ),
      )
      .sort(bySend)
      .at(-1);
    if (event !== undefined) {
      found.push({ stationId: station.id, stationName: station.name, sentEventId: event.id });
    }
  }
  return found.sort((a, b) => rank[kindOf(a, stations)] - rank[kindOf(b, stations)]);
}

function kindOf(t: LastTicket, stations: readonly Station[]): Station['kind'] {
  return stations.find((s) => s.id === t.stationId)?.kind ?? 'other';
}

/**
 * One entry per station that got a ticket whose lines still count (not voided, not replaced),
 * from the order's `sent` events, kitchen first. A station the device no longer knows is left
 * out: there is no printer to name.
 */
export function lastTickets(order: Order | null, stations: readonly Station[]): LastTicket[] {
  if (order === null) return [];
  const live = new Set(
    (order.lines ?? [])
      .filter((line) => line.void == null && line.superseded_by == null)
      .map((line) => line.id),
  );
  const rank = { kitchen: 0, bar: 1, other: 2 };
  const found: Station[] = [];
  // TM-2126: the last ticket a station drew, as "Reimprimir comanda" copies it (a send of dishes
  // another tablet had already sent drew none).
  const drawn = ticketLines(order, (e) => stationOf(e, stations));
  for (const station of stations) {
    const last = [...(order.events ?? [])]
      .filter(
        (e) =>
          e.kind === 'sent' &&
          e.data?.station_id === station.id &&
          (drawn.get(e.id)?.length ?? 0) > 0,
      )
      .sort(bySend)
      .at(-1);
    const ids = last === undefined ? [] : (drawn.get(last.id) ?? []);
    if (ids.some((lineId) => live.has(lineId))) found.push(station);
  }
  return found
    .sort((a, b) => rank[a.kind] - rank[b.kind])
    .map((station) => ({ stationId: station.id, stationName: station.name }));
}
