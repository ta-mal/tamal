import type { Check, Order } from '@tamal/api-client';

/**
 * The checks the last split dropped (`in_split: false`) that a payment or a dish still points
 * at (#838 item 3). The server keeps them, flags the order `sync_conflict` and a person settles
 * it; the tablet never hides them, so what the checks show adds up to what the order says.
 */
export function leftoverChecks(order: Order): Check[] {
  return order.checks
    .filter(
      (check) => check.in_split === false && (check.totals.total !== 0 || check.totals.paid !== 0),
    )
    .sort((a, b) => a.seq - b.seq);
}
