import type { Order } from '@tamal/api-client';
import type { Floor } from '../../../local/queries';

/**
 * #1294 (proposed, recommended default): the `merged_in` marks (contract 5.3 rule 17) this
 * tablet already knew, by bill. A floor that is only looked at is told of a join another tablet
 * made when a pull brings a mark it did not know.
 */
export type KnownMarks = Map<string, Set<string>>;

/**
 * The bill's `merged_in` marks of joins. #1447: a mark that moved no dish and only carried
 * take-offs on (`carried_take_offs`, the stranded-dish rescue's) is no join: nobody is told.
 */
export const joinMarksOf = (order: Order) =>
  (order.events ?? []).filter(
    (event) =>
      event.kind === 'merged_in' &&
      !(
        event.data?.line_count === 0 &&
        typeof event.data.carried_take_offs === 'number' &&
        event.data.copy_of === undefined
      ),
  );

const marksOf = joinMarksOf;

/**
 * The tables whose bills another device joined since the last call. `known` is updated in place.
 * #1298 (proposed, recommended default): no clock is read, since a mark's time is the other
 * tablet's clock. The first floor this tablet holds any bill of (`known` still empty) is what it
 * already had or its first pull of history: it is only learned, said nothing about, whether it is
 * the first call or a later one after an empty floor. Every bill that appears after that is news
 * when it carries a mark of another device. A join this device made itself is told by its own
 * words and never counted here.
 */
export function joinsByOthers(floor: Floor, known: KnownMarks, deviceId: string | null): string[] {
  const first = known.size === 0;
  const tables: string[] = [];
  for (const area of floor.areas) {
    for (const each of area.tables) {
      let told = false;
      for (const order of each.orders) {
        // TODO: #1586 a second fold of a bill already joined here (its own marks, #1539 6b) tells again.
        const marks = marksOf(order);
        const before = known.get(order.id);
        known.set(order.id, new Set([...(before ?? []), ...marks.map((mark) => mark.id)]));
        if (first || told) continue;
        const fresh = marks.filter((mark) => !before?.has(mark.id));
        if (fresh.length === 0 || fresh.every((mark) => mark.device_id === deviceId)) continue;
        told = true;
        tables.push(each.table.id);
      }
    }
  }
  return tables;
}
