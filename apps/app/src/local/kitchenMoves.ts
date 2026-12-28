import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { type KitchenStaff, marksReady, vouchedIds } from '../modules/pos/order/allergy';
import { partStationsOf } from './comboParts';
import { type Actor, eventOf, instantOf, saved } from './orderDocs';

/**
 * #1811 (proposed, recommended default "pasar-a-estacion", waiter loop r47): a dish moved to another
 * station from Cocina ("Pasar a Barra").
 *
 * The cook's "Pasar a…" adds a `kitchen_moved` event, `data` `{line_id, from_station_id,
 * to_station_id}`. Events are added by id and never rewritten; the line keeps its station, its
 * sent time and its note. A dish is at the `to_station_id` of its latest move that counts (its own
 * clock: `at` to the millisecond, the higher event id breaking a tie), else where it was sent. A
 * move counts by "Listo"'s rule (`marksReady`), only for a sent dish with no part at another station
 * (#1725), with canonical ids, and not once the dish was ready where it was at the move's instant
 * (a counted, not recalled "Listo" naming it, dated at or before the move, of the station it was at;
 * any station while it was never moved). Once moved, only a "Listo" of the station it is at marks it
 * ready (`kitchenRecall.countedReadyLines`). "Deshacer" is a move back. Nothing here reads the
 * order of arrival. The server's twin is `tamal_pos_core.kitchen_moves`, held to this by
 * `packages/api-contracts/vectors/kitchen_moves.json`.
 */

/** Where a moved dish is, and the move that put it there. */
export interface LineMove {
  stationId: string;
  /** The station the latest counted move took it from (its `from_station_id`); null: unreadable. */
  fromStationId: string | null;
  eventId: string;
  at: string;
}

const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const canonical = (raw: unknown): string | null =>
  typeof raw === 'string' && CANONICAL.test(raw) ? raw : null;

type Moved = Pick<OrderLine, 'id' | 'sent_at' | 'station_id' | 'modifiers'>;

/**
 * Each moved dish's place. `ready`: the counted "Listo" events no recall took back whole, each
 * with the lines it still marks (a recall of some dishes applied).
 */
export function movesFrom(
  order: Pick<Order, 'events'> & { lines?: readonly Moved[] | null },
  kitchen: KitchenStaff,
  ready: readonly { event: OrderEvent; lineIds: readonly string[] }[],
): Map<string, LineMove> {
  const lines = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  const vouched = vouchedIds(order);
  const candidates: { ms: number; event: OrderEvent; lineId: string; to: string }[] = [];
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_moved' || !marksReady(event, kitchen, vouched)) continue;
    const lineId = canonical(event.data?.line_id);
    const to = canonical(event.data?.to_station_id);
    const ms = Date.parse(event.at);
    if (lineId === null || to === null || Number.isNaN(ms)) continue;
    const line = lines.get(lineId);
    if (line?.sent_at == null || partStationsOf(line).size > 0) continue;
    candidates.push({ ms, event, lineId, to });
  }
  candidates.sort((a, b) => a.ms - b.ms || (a.event.id < b.event.id ? -1 : 1));
  const moved = new Map<string, LineMove>();
  for (const { ms, event, lineId, to } of candidates) {
    const current = moved.get(lineId);
    const here =
      current === undefined ? (lines.get(lineId)?.station_id ?? null) : current.stationId;
    if (to === here) continue;
    const doneHere = ready.some(
      (r) =>
        r.lineIds.includes(lineId) &&
        Date.parse(r.event.at) <= ms &&
        (current === undefined || r.event.data?.station_id === current.stationId),
    );
    if (doneHere) continue;
    moved.set(lineId, {
      stationId: to,
      fromStationId: canonical(event.data?.from_station_id),
      eventId: event.id,
      at: event.at,
    });
  }
  return moved;
}

/** "Pasar a…": one `kitchen_moved` taking a dish of a Cocina ticket to another station. */
export function recordKitchenMoved(
  order: Order,
  move: { line_id: string; from_station_id: string; to_station_id: string },
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  return saved(order, at, {}, [eventOf('kitchen_moved', actor, at, { ...move })]);
}
