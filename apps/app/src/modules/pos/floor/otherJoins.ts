import type { Order } from '@tamal/api-client';
import type { Floor } from '../../../local/queries';

/**
 * #1294 (proposed, recommended default): the `merged_in` marks (contract 5.3 rule 17) this
 * tablet already knew, by bill. A floor that is only looked at is told of a join another tablet
 * made when a pull brings a mark it did not know.
 */
export type KnownMarks = Map<string, Set<string>>;

/** A bill this tablet had not seen before is only news when its mark is this recent. */
// TODO: #1298 the mark's time is the other tablet's clock.
export const NEW_BILL_MARK_MS = 120_000;

const marksOf = (order: Order) =>
  (order.events ?? []).filter((event) => event.kind === 'merged_in');

/**
 * The tables whose bills another device joined since the last call. `known` is updated in place;
 * the first call (`known` empty and `first`) only learns what is already there. A bill that
 * appears later (the other tablet made it and joined it already) counts only for a mark of the
 * last two minutes, so a first pull of old history says nothing. A join this device made itself
 * is told by its own words and never counted here.
 */
export function joinsByOthers(
  floor: Floor,
  known: KnownMarks,
  first: boolean,
  deviceId: string | null,
  nowMs: number,
): string[] {
  const tables: string[] = [];
  for (const area of floor.areas) {
    for (const each of area.tables) {
      let told = false;
      for (const order of each.orders) {
        const marks = marksOf(order);
        const before = known.get(order.id);
        known.set(order.id, new Set([...(before ?? []), ...marks.map((mark) => mark.id)]));
        if (first || told) continue;
        const fresh = marks.filter((mark) =>
          before === undefined
            ? nowMs - Date.parse(mark.at) <= NEW_BILL_MARK_MS
            : !before.has(mark.id),
        );
        if (fresh.length === 0 || fresh.every((mark) => mark.device_id === deviceId)) continue;
        told = true;
        tables.push(each.table.id);
      }
    }
  }
  return tables;
}
