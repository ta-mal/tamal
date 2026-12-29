/**
 * TM-2148: what each station chip on Cocina counts, and the line the empty screen adds when the
 * open station has nothing but another one has tickets. Pure, so the rules are pinned by
 * `stationCounts.test.ts` without a screen.
 */

export interface StationRef {
  id: string;
  name: string;
}

/** The pending tickets of each station (`countOf` is the same list the open station draws). */
export function stationCounts(
  stations: readonly StationRef[],
  countOf: (stationId: string) => number,
): ReadonlyMap<string, number> {
  return new Map(stations.map((s) => [s.id, countOf(s.id)]));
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
