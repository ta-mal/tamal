import type { Order, OrderLine } from '@tamal/api-client';

/**
 * #1626 (skeptic round 4): the checks a dish bears on: every check of an equal split, the checks
 * that share it (#1618), every check of a split by seat for a dish with no seat (#1289), else its
 * own check.
 */
function checksOf(order: Order, line: OrderLine): string[] {
  const inSplit = order.checks.filter((check) => check.in_split !== false).map((c) => c.id);
  if (order.split_mode === 'equal') return inSplit;
  const shared = line.share_check_ids ?? [];
  if (shared.length > 0) return shared;
  if (order.split_mode === 'by_seat' && line.seat == null) return inSplit;
  return [line.check_id];
}

/**
 * Whether a sold-out dish nobody sent can still come off the order before Cobrar: not when a
 * check it bears on already took a payment. That payment is never rewritten, so taking the dish
 * off could leave the check paid more than it owes (`paid_over_total`) and keep the cashier on the
 * order for good; such a dish stays, as charged.
 */
export function mayDropSoldOut(order: Order, line: OrderLine): boolean {
  const paid = new Set(order.checks.filter((check) => check.totals.paid > 0).map((c) => c.id));
  return !checksOf(order, line).some((id) => paid.has(id));
}
