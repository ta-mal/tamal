import type { Order, OrderLine } from '@tamal/api-client';
import { PosError, removeLine } from '../../../local/orderDocs';

/**
 * #1626 (skeptic rounds 4 and 5): which sold-out dishes nobody sent Cobrar and Cuenta may take
 * off. A payment is never rewritten, so a removal that would leave a check paid more than it owes
 * is refused (`paid_over_total`): through the dish's own check, a check that shares it, a part of
 * an equal split, or an order discount that spreads over the dishes left. Rather than guess, each
 * removal is tried on a copy in the order the drop makes them (`useOrderActions.drop`), so the
 * answer is always the rule `removeLine` applies. A dish whose removal would be refused stays, as
 * charged, and the cashier is never kept on the order by a removal that cannot save.
 */
export function droppableSoldOut(
  order: Order,
  rows: readonly { key: string; line: OrderLine }[],
): Set<string> {
  const keys = new Set<string>();
  let rest = order;
  for (const row of rows) {
    try {
      rest = removeLine(rest, row.line.id, { by: '', deviceId: '', now: Date.now() });
      keys.add(row.key);
    } catch (error) {
      if (!(error instanceof PosError)) throw error;
    }
  }
  return keys;
}
