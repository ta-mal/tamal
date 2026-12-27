import type { Check, Order } from '@tamal/api-client';
import { firstShare } from './divide';

/**
 * #1695 (proposed, recommended default, waiter loop r26) "Juntar cuentas": the checks of Cobrar
 * that may be joined to split what they owe in equal parts. Only in a split by dish or by seat,
 * only checks of the split that still owe and have no payment standing (what was paid stays as
 * it is: a check with a payment is charged on its own). Offered when two or more qualify.
 */
export function joinable(order: Order, checks: readonly Check[]): Check[] {
  if (order.split_mode !== 'by_item' && order.split_mode !== 'by_seat') return [];
  const paid = new Set(
    (order.payments ?? []).filter((x) => x.reversal == null).map((x) => x.check_id),
  );
  const found = checks.filter(
    (check) => check.in_split !== false && check.totals.due > 0 && !paid.has(check.id),
  );
  return found.length >= 2 ? found : [];
}

/**
 * What each of the chosen checks pays once joined, as the money rules divide the group (the
 * first by number takes the leftover centavo): the first part, shown as "c/u".
 */
export function joinedEach(checks: readonly Check[], chosen: ReadonlySet<string>): number {
  const picked = checks.filter((check) => chosen.has(check.id));
  if (picked.length < 2) return 0;
  return firstShare(
    picked.reduce((sum, check) => sum + check.totals.due, 0),
    picked.length,
  );
}
