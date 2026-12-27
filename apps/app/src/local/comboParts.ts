import type { Order, OrderLine, Station } from '@tamal/api-client';

/**
 * #1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): each part of a
 * combo goes to its own station.
 *
 * An option may name its own station (`ModifierOption.station_id`, "Sale por: Barra"); the sale
 * copies it onto the sold option (`LineModifier.station_id`) when it is another than the station
 * the dish goes to on the selling device (`LineInput.sentTo`).
 * The line then has one part per station: its own part (null here), with the line's name and
 * every option that names no other station, and one part per other station, with the line's name
 * and only those options. Each part is sent, made, marked "Listo" and remade on its own: a
 * `kitchen_ready` or `line_remade` of one of the line's other stations is about that part, any
 * other station is about the line's own part. The line is ready once every part is. The price
 * never changes. The server's twin is `tamal_pos_core.combo_parts`, held to this by
 * `packages/pos-core/tests/vectors/combo_parts.json`.
 */

type Parted = Pick<OrderLine, 'station_id' | 'modifiers'>;

const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The stations of the line's other parts: those its options name that are not its own. */
export function partStationsOf(line: Parted): Set<string> {
  const own = line.station_id ?? null;
  const found = new Set<string>();
  for (const m of line.modifiers ?? []) {
    const at = m.station_id ?? null;
    if (at !== null && at !== own) found.add(at);
  }
  return found;
}

/**
 * The part of `line` an event of `station` (its `data.station_id`) is about: that station when it
 * is one of the line's other stations (in its canonical spelling), else null, the line's own part.
 */
export function partOf(line: Parted, station: unknown): string | null {
  if (typeof station !== 'string' || !CANONICAL.test(station)) return null;
  return partStationsOf(line).has(station) ? station : null;
}

/** Every part of the line: its own (null) first, then one per other station. */
export function partsOf(line: Parted): (string | null)[] {
  return [null, ...[...partStationsOf(line)].sort()];
}

/** One key per part of a line, for sets and maps. */
export function partKey(lineId: string, part: string | null): string {
  return part === null ? lineId : `${lineId}|${part}`;
}

/**
 * Where a line goes on this device: its own station first (the dish's, else `fallback`, where
 * "Enviar" sends a dish with no station), then each other station its options name that this
 * device knows. An option at a station this device does not know goes with the dish.
 */
export function lineStationsOf(
  line: Parted,
  stations: readonly Station[],
  fallback: string | null,
): string[] {
  const own = stations.some((s) => s.id === line.station_id) ? (line.station_id ?? null) : fallback;
  const found: string[] = own === null ? [] : [own];
  for (const at of [...partStationsOf(line)].sort()) {
    if (at !== own && stations.some((s) => s.id === at)) found.push(at);
  }
  return found;
}

/**
 * Whether the part of `line` that `stationId` makes was sent: a line with no other part is sent
 * once (`sent_at`); a line with parts, when a `sent` event naming it is about the same part. A
 * sent line no `sent` event names took a new id after it was sent (a part void, a join, a fold
 * keep `sent_at` and copy no event): every part of it was sent, so it is never sent again.
 */
export function partSent(
  order: Pick<Order, 'events'>,
  line: Parted & Pick<OrderLine, 'id' | 'sent_at'>,
  stationId: string,
): boolean {
  if (line.sent_at == null) return false;
  if (partStationsOf(line).size === 0) return true;
  const part = partOf(line, stationId);
  const naming = (order.events ?? []).filter(
    (event) =>
      event.kind === 'sent' &&
      Array.isArray(event.data?.line_ids) &&
      event.data.line_ids.includes(line.id),
  );
  if (naming.length === 0) return true;
  return naming.some((event) => partOf(line, event.data?.station_id) === part);
}

/**
 * The live dishes already sent (`sent_at`) that still owe a station their part, with those
 * stations: a combo whose drink's ticket at Barra timed out. "Enviar" sends them; they are never
 * unsent rows (a dish Cocina has is not taken off without a void).
 */
export function owedPartsOf(
  order: Pick<Order, 'events' | 'lines'> | null,
  stations: readonly Station[],
): { line: OrderLine; stations: string[] }[] {
  if (order === null) return [];
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  return (order.lines ?? []).flatMap((line) => {
    if (line.sent_at == null || line.void != null || line.superseded_by != null) return [];
    if (partStationsOf(line).size === 0) return [];
    const owed = unsentStationsOf(order, line, stations, fallback?.id ?? null);
    return owed.length === 0 ? [] : [{ line, stations: owed }];
  });
}

/** The stations of `line` (`lineStationsOf`) whose part was not sent yet. */
export function unsentStationsOf(
  order: Pick<Order, 'events'>,
  line: Parted & Pick<OrderLine, 'id' | 'sent_at'>,
  stations: readonly Station[],
  fallback: string | null,
): string[] {
  return lineStationsOf(line, stations, fallback).filter((at) => !partSent(order, line, at));
}

/**
 * The line as the ticket of `stationId` shows it: the line's name with only that part's options.
 * At the line's own station (or any station that is not one of its other known ones), every option
 * that names no other known station. A dish whose station this device does not know goes to the
 * first kitchen station (as "Enviar" sends it): an option made there goes with the dish.
 */
export function partLine<T extends Parted>(
  line: T,
  stationId: string,
  stations: readonly Station[],
): T {
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  const ownHere = stations.some((s) => s.id === line.station_id)
    ? (line.station_id ?? null)
    : (fallback?.id ?? null);
  const others = new Set(
    [...partStationsOf(line)].filter((at) => at !== ownHere && stations.some((s) => s.id === at)),
  );
  if (others.size === 0) return line;
  const mine = others.has(stationId) ? stationId : null;
  const modifiers = (line.modifiers ?? []).filter((m) => {
    const at = m.station_id ?? null;
    const part = at !== null && others.has(at) ? at : null;
    return part === mine;
  });
  return { ...line, modifiers };
}
