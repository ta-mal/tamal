import type { Check, Order } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { S } from '../../../strings';

/**
 * #1321: in a split by dish where every check holds the dishes of exactly one seat, and no two
 * checks share a seat, the waiter reads "Asiento 3", not "Cuenta 2 de 3". Read from the dishes
 * as they stand, so nothing new is stored or synced; a dish with no seat does not count. When
 * any check is mixed or holds no seat the whole split keeps its numbered names, so the names
 * never mix two kinds. Null: this check has no seat name.
 */
export function seatCheckName(order: Order, check: Check): string | null {
  if (order.split_mode !== 'by_item' && order.split_mode !== 'by_seat') return null;
  const inSplit = order.checks.filter((each) => each.in_split !== false);
  if (inSplit.length < 2) return null;
  const seatOf = new Map<string, number>();
  const taken = new Set<number>();
  for (const each of inSplit) {
    const seats = new Set<number>();
    const held = new Set<number>();
    for (const line of order.lines ?? []) {
      if (line.check_id !== each.id || !counts(line) || line.seat == null) continue;
      // #1618: a dish some checks share is no one seat's. #1695: but a check whose every dish is
      // shared (seats grouped by "Juntar asientos") keeps the seat of the dishes it holds.
      if ((line.share_check_ids ?? []).length === 0) seats.add(line.seat);
      else held.add(line.seat);
    }
    if (seats.size === 0) for (const seat of held) seats.add(seat);
    const [seat] = [...seats];
    if (seats.size !== 1 || seat === undefined || taken.has(seat)) return null;
    taken.add(seat);
    seatOf.set(each.id, seat);
  }
  const seat = seatOf.get(check.id);
  return seat === undefined ? null : S.pos.split.seatName(seat);
}

/** "Cuenta del asiento 3 impresa." or "Cuenta 2 impresa." for the note after a check's bill is printed. */
export function seatPrinted(order: Order | null, check: { id: string; seq: number }): string {
  const name =
    order === null
      ? null
      : seatCheckName(
          order,
          order.checks.find((c) => c.id === check.id) ?? ({ id: check.id } as Check),
        );
  return name === null ? S.pos.split.billPrinted(check.seq) : S.pos.split.seatPrinted(name);
}
