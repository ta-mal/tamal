import type { Order, OrderEvent } from '@tamal/api-client';
import { type KitchenStaff, marksReady, vouchedIds } from '../modules/pos/order/allergy';
import { partKey, partOf, partsOf } from './comboParts';
import { type LineMove, movesFrom } from './kitchenMoves';
import { type Actor, eventOf, instantOf, saved } from './orderDocs';

type WithLines = Pick<Order, 'events'> & Partial<Pick<Order, 'lines'>>;

/**
 * #1658 (proposed, recommended default, waiter loop r20): a "Listo" taken back on Cocina.
 *
 * "Volver a cocina" on a ticket of Cocina's "Listas" adds a `kitchen_recalled` event naming, by
 * id, the `kitchen_ready` events it takes back (`data.event_ids`). Events are added by id and never
 * rewritten: the "Listo" stays as it was and only stops counting, so the ticket is back on Cocina
 * and no tile or take-out card reads it ready. A later "Listo" is a new event and counts. Nothing
 * here reads a clock, so every device ends the same in any order of arrival.
 *
 * A recall counts by "Listo"'s own rule (`marksReady`: proven or vouched, and not by a person the
 * staff list shows without `pos.kitchen`). The server's twin is
 * `tamal_pos_core.kitchen_recall`, held to this by `packages/pos-core/tests/vectors/kitchen_recall.json`.
 */

/** An id in its canonical spelling (lowercase, hyphens), as the server compares it. */
const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The canonical ids a list of `data` names; anything else is skipped. */
function canonicalIdsOf(raw: unknown): string[] {
  return idsOf(raw).filter((each) => CANONICAL.test(each));
}

/**
 * What the counted recalls of the order take back: whole "Listo" events (`whole`), and, #1712,
 * some lines of others (`lines`, by event id): a recall with `data.line_ids` takes back only
 * those lines of each "Listo" it names (canonical spelling); null or left out, the whole "Listo";
 * not a list, nothing.
 */
export function takenBackOf(
  order: Pick<Order, 'events'>,
  kitchen: KitchenStaff,
): { whole: Set<string>; lines: Map<string, Set<string>> } {
  const vouched = vouchedIds(order);
  // A dish recall keeps, per counted "Listo" it names, only the lines that "Listo" names: the work
  // stays in step with the order's real events and lines, however long the lists pushed.
  const ready = new Map<string, Set<string>>();
  for (const event of order.events ?? []) {
    if (event.kind === 'kitchen_ready' && marksReady(event, kitchen, vouched)) {
      ready.set(event.id, new Set(canonicalIdsOf(event.data?.line_ids)));
    }
  }
  const whole = new Set<string>();
  const lines = new Map<string, Set<string>>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_recalled' || !marksReady(event, kitchen, vouched)) continue;
    const named = new Set(canonicalIdsOf(event.data?.event_ids));
    const only: unknown = event.data?.line_ids;
    if (only == null) {
      for (const each of named) whole.add(each);
      continue;
    }
    const dishes = new Set(canonicalIdsOf(only));
    for (const each of named) {
      const own = ready.get(each);
      if (own === undefined) continue;
      const [small, large] = own.size <= dishes.size ? [own, dishes] : [dishes, own];
      const taken = lines.get(each) ?? new Set<string>();
      for (const id of small) if (large.has(id)) taken.add(id);
      if (taken.size > 0) lines.set(each, taken);
    }
  }
  return { whole, lines };
}

/**
 * Every event id a counted recall of the order takes back whole, whatever the event is (#1712: a
 * recall of some dishes leaves the rest of its "Listo" counting).
 */
export function namedByRecalls(order: Pick<Order, 'events'>, kitchen: KitchenStaff): Set<string> {
  return takenBackOf(order, kitchen).whole;
}

/** The ids of the counted `kitchen_ready` events of the order a counted recall takes back whole. */
export function recalledReadyIds(order: Pick<Order, 'events'>, kitchen: KitchenStaff): Set<string> {
  const vouched = vouchedIds(order);
  const named = namedByRecalls(order, kitchen);
  const found = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_ready' || !named.has(event.id)) continue;
    if (marksReady(event, kitchen, vouched)) found.add(event.id);
  }
  return found;
}

/**
 * The "Listo" events of the order that count (`marksReady`, #1571, #1575, #1580) and that no
 * counted recall took back whole: what every screen reads as ready (#1712: but the lines
 * `countedReadyLines` drops).
 */
export function countedReady(order: Pick<Order, 'events'>, kitchen: KitchenStaff): OrderEvent[] {
  const vouched = vouchedIds(order);
  const recalled = recalledReadyIds(order, kitchen);
  return (order.events ?? []).filter(
    (event) =>
      event.kind === 'kitchen_ready' &&
      !recalled.has(event.id) &&
      marksReady(event, kitchen, vouched),
  );
}

/** #1712: each counted "Listo" not taken back whole, with its lines a recall did not take back. */
function uncutReadyLines(
  order: Pick<Order, 'events'>,
  kitchen: KitchenStaff,
): { event: OrderEvent; lineIds: string[] }[] {
  const taken = takenBackOf(order, kitchen).lines;
  return countedReady(order, kitchen).map((event) => {
    const gone = taken.get(event.id);
    const lineIds = idsOf(event.data?.line_ids);
    return { event, lineIds: gone === undefined ? lineIds : lineIds.filter((id) => !gone.has(id)) };
  });
}

/**
 * #1811: each dish moved with "Pasar a…" and the station it is at now (`kitchenMoves`); a dish
 * left out is where it was sent. An order given without its lines moves nothing.
 */
export function movesOf(order: WithLines, kitchen: KitchenStaff): Map<string, LineMove> {
  return movesFrom(order, kitchen, uncutReadyLines(order, kitchen));
}

/**
 * #1712: each counted "Listo" not taken back whole, with the lines it still marks ready: its
 * `line_ids` but those a recall of some dishes took back from it. #1811: and but a dish moved to
 * another station, unless this "Listo" is of the station the dish is at now.
 */
export function countedReadyLines(
  order: WithLines,
  kitchen: KitchenStaff,
): { event: OrderEvent; lineIds: string[] }[] {
  const uncut = uncutReadyLines(order, kitchen);
  const moved = movesFrom(order, kitchen, uncut);
  if (moved.size === 0) return uncut;
  return uncut.map(({ event, lineIds }) => ({
    event,
    lineIds: lineIds.filter((id) => {
      const move = moved.get(id);
      return move === undefined || event.data?.station_id === move.stationId;
    }),
  }));
}

/** The ids a list of `data` names (`line_ids`, `remake_ids`), strings only. */
export function idsOf(raw: unknown): string[] {
  return Array.isArray(raw)
    ? (raw as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
}

/**
 * #1725: the parts of lines a counted, not recalled "Listo" marks ready: the part its station is
 * about (`comboParts.partOf`). A line id the order does not have is its own part.
 */
export function readyPartsOf(
  order: WithLines,
  kitchen: KitchenStaff,
): { lineId: string; part: string | null }[] {
  const lines = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  const seen = new Map<string, { lineId: string; part: string | null }>();
  for (const { event, lineIds } of countedReadyLines(order, kitchen)) {
    for (const lineId of lineIds) {
      const line = lines.get(lineId);
      const part = line === undefined ? null : partOf(line, event.data?.station_id);
      seen.set(partKey(lineId, part), { lineId, part });
    }
  }
  return [...seen.values()];
}

/** #1725: the keys (`partKey`) of `readyPartsOf`. */
export function readyPartKeys(order: WithLines, kitchen: KitchenStaff): Set<string> {
  return new Set(readyPartsOf(order, kitchen).map(({ lineId, part }) => partKey(lineId, part)));
}

/**
 * The lines a counted, not recalled "Listo" names (#1712: and no recall took back from it).
 * #1725: a line with parts at other stations once every part is marked.
 */
export function readyLineIds(order: WithLines, kitchen: KitchenStaff): Set<string> {
  const keys = readyPartKeys(order, kitchen);
  const lines = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  const found = new Set<string>();
  for (const { lineId } of readyPartsOf(order, kitchen)) {
    const line = lines.get(lineId);
    if (line === undefined || partsOf(line).every((part) => keys.has(partKey(lineId, part)))) {
      found.add(lineId);
    }
  }
  return found;
}

/**
 * #1712: each ready line with the counted "Listo" events that still mark it: what taking that one
 * dish back names (`recordDishRecalled`).
 */
export function readyCoverOf(
  order: WithLines,
  kitchen: KitchenStaff,
  /**
   * #1725: only the "Listo" events about this station's part of a combo (its drink at Barra is
   * not marked by Cocina's "Listo"); a dish with no other part, any. Left out: every one.
   */
  stationId?: string,
): Map<string, string[]> {
  const lines = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  const cover = new Map<string, string[]>();
  for (const { event, lineIds } of countedReadyLines(order, kitchen)) {
    for (const id of lineIds) {
      const line = lines.get(id);
      if (
        stationId !== undefined &&
        line !== undefined &&
        partOf(line, event.data?.station_id) !== partOf(line, stationId)
      ) {
        continue;
      }
      cover.set(id, [...(cover.get(id) ?? []), event.id]);
    }
  }
  return cover;
}

/**
 * #1597, #1673: the remakes a counted, not recalled "Listo" names (`remake_ids`): their REHACER
 * ticket was marked Listo. The server's twin is `tamal_pos_core.kitchen_ready_remakes`.
 */
export function readyRemakeIds(order: Pick<Order, 'events'>, kitchen: KitchenStaff): Set<string> {
  return new Set(countedReady(order, kitchen).flatMap((event) => idsOf(event.data?.remake_ids)));
}

/** "Volver a cocina": one `kitchen_recalled` naming the "Listo" events of a ticket. */
export function recordKitchenRecalled(
  order: Order,
  recall: { station_id: string; event_ids: readonly string[] },
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  return saved(order, at, {}, [
    eventOf('kitchen_recalled', actor, at, {
      station_id: recall.station_id,
      event_ids: [...recall.event_ids],
    }),
  ]);
}

/**
 * #1712 (proposed, recommended default, waiter loop r28): one dish of a ticket taken back (its
 * line tapped again on Cocina, or its "Volver a cocina" on Listas): one `kitchen_recalled` naming
 * the "Listo" events that mark it and, in `line_ids`, only that dish. The rest of those "Listo"
 * events still count.
 */
export function recordDishRecalled(
  order: Order,
  recall: { station_id: string; event_ids: readonly string[]; line_id: string },
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  return saved(order, at, {}, [
    eventOf('kitchen_recalled', actor, at, {
      station_id: recall.station_id,
      event_ids: [...recall.event_ids],
      line_ids: [recall.line_id],
    }),
  ]);
}
