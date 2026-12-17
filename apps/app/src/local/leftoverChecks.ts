import type { Centavos, Check, Order } from '@tamal/api-client';
import { netDuesOf } from '@tamal/money';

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

/**
 * What each check still asks Cobrar to take: its due, less its part of the credit of the table
 * (#1054; the rule is `netDuesOf` in `@tamal/money`, shared with the printed bill and, on the
 * server side, with the QR checkout, #1058).
 */
export function netDues(order: Order): Map<string, number> {
  return netDuesOf(order.checks);
}

/**
 * The checks Cobrar can charge (#1054): the checks of the split with something left after the
 * credit of a dropped check, then each dropped check that still owes (its `due` is then what
 * "Cuenta anterior ... por cobrar" says). The `due` of each is what may be charged now.
 */
export function payableChecks(order: Order): Check[] {
  const net = netDues(order);
  const split = order.checks
    .filter((check) => check.in_split !== false)
    .sort((a, b) => a.seq - b.seq)
    .flatMap((check) => {
      const due = net.get(check.id) ?? 0;
      return due > 0 ? [{ ...check, totals: { ...check.totals, due: due as Centavos } }] : [];
    });
  const dropped = leftoverChecks(order).flatMap((check) => {
    const due = net.get(check.id) ?? 0;
    return due > 0 ? [{ ...check, totals: { ...check.totals, due: due as Centavos } }] : [];
  });
  return [...split, ...dropped];
}

/** What may be charged on a check now: its net due in the split, its own due when dropped. */
export function chargeableDue(order: Order, checkId: string): number {
  return payableChecks(order).find((check) => check.id === checkId)?.totals.due ?? 0;
}
