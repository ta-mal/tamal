/**
 * TM-2148: what each station chip on Cocina counts, and the line the empty screen adds when the
 * open station has nothing but another one has tickets. Pure, so the rules are pinned by
 * `stationCounts.test.ts` without a screen.
 */

export interface StationRef {
  id: string;
  name: string;
}

/** The part of a ticket the count reads: a ticket is one order's send to one station. */
export interface CountedTicket {
  key: string;
  stationId: string;
}

/**
 * The pending tickets of each station: the list that station draws, less the tickets whose "Listo"
 * is written and only waiting out its "Deshacer" time (`hidden`, the unread `Held` tickets): those
 * are not pending on the open station and must not be on its chip either. A ticket is hidden only
 * at its own station: one send to two stations makes two tickets with the same key.
 */
export function stationCounts(
  stations: readonly StationRef[],
  ticketsOf: (stationId: string) => readonly CountedTicket[],
  hidden: readonly CountedTicket[] = [],
): ReadonlyMap<string, number> {
  return new Map(
    stations.map((s) => [
      s.id,
      ticketsOf(s.id).filter((t) => !hidden.some((h) => h.key === t.key && h.stationId === s.id))
        .length,
    ]),
  );
}

/** The station to point at from an empty one: the one with most tickets, the first on a tie. */
export function otherStationWithTickets(
  stations: readonly StationRef[],
  counts: ReadonlyMap<string, number>,
  openId: string,
): { id: string; name: string; count: number } | null {
  let best: { id: string; name: string; count: number } | null = null;
  for (const s of stations) {
    const count = counts.get(s.id) ?? 0;
    if (s.id !== openId && count > 0 && (best === null || count > best.count)) {
      best = { id: s.id, name: s.name, count };
    }
  }
  return best;
}
