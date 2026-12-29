import type { Order } from '@tamal/api-client';
import type { Floor } from '../../../local/queries';
import { mergeBlock } from '../../../local/transferDocs';
import { S } from '../../../strings';
import { messageOf } from '../useOrderActions';

/** Every other open order of the location, the table's ones first: where this one can go. */
export function candidates(order: Order, floor: Floor): Order[] {
  const all = [
    ...floor.areas.flatMap((a) => a.tables.flatMap((t) => t.orders)),
    ...floor.elsewhere,
  ];
  return all.filter(
    (each) =>
      each.id !== order.id &&
      each.location_id === order.location_id &&
      each.split_mode !== 'by_item' &&
      each.split_mode !== 'by_seat',
  );
}

/** A payment that stands on the order: a reversed one moves no money (#1301). */
export function hasStandingPayment(order: Order): boolean {
  return (order.payments ?? []).some((payment) => payment.reversal == null);
}

/**
 * #1996 (proposed, recommended default "unir-con-cobros"): which bill goes into which. A bill with
 * a payment that stands is never folded away (a payment stays on the order it was taken on), so
 * when the open bill has one, the other bill joins into it; otherwise the open bill joins into the
 * other one, as before. The join itself is the same (`mergeOrders`, contract 5.3 rule 17).
 */
export function joinWay(order: Order, other: Order): { source: Order; target: Order } {
  return hasStandingPayment(order)
    ? { source: other, target: order }
    : { source: order, target: other };
}

/**
 * #1996: when the open bill has a payment, why `other` cannot join into it, in words for its chip
 * (design 5.7: the rules that depend on the other bill show on it), or null. Null as well when the
 * open bill goes into the other one: those reasons are the open bill's own (`TransferSheet`).
 */
export function otherBlockText(order: Order, other: Order): string | null {
  if (!hasStandingPayment(order)) return null;
  const block = mergeBlock(other, order);
  if (block === null) return null;
  const T = S.pos.transferSheet;
  if (block.code === 'merge_paid') return T.otherPaid;
  if (block.code === 'merge_discounted') return T.otherDiscounted;
  return messageOf(block);
}
