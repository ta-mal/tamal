import type { Order } from '@tamal/api-client';
import { CANONICAL_ID, countedHandOvers, waiterAt } from './handOvers';
import { saleTotal } from './walkout';

/**
 * #1640 (proposed, recommended default "venta-por-cobro"): whose sale a closed bill is, by the
 * same verified hand-overs that decide whose tips are whose (`handOvers.ts`, #1602). Each standing
 * payment (no reversal) is the sale of who held the table when it was taken (`waiterAt`), for its
 * amount (never its tip), in (clock, id) order and stopped at the bill's total; what the payments
 * leave of the total is the sale of who held it when it closed (`holderAtClose`), whose "cuenta
 * cobrada" the bill also is. So an unverified hand-over moves no sale, as it moves no tip, and the
 * shares add up to the total. A holder that is no canonical id is nobody. The server's
 * `tamal_pos_core.waiter_sales`.
 */

/** Who holds the order by the hand-overs that count (never `assigned_to`); null: nobody. */
export function holderAtClose(order: Order): string | null {
  const chain = countedHandOvers(order);
  const who = chain.at(-1)?.to ?? order.opened_by;
  return CANONICAL_ID.test(who) ? who : null;
}

// TODO: #1646 flag a payment dated back into an earlier holder's time before a server report
// uses this rule (Mi turno only, on the tablet, today).
/**
 * The bill's total (`totals.total`, no tip) by who sold it, in centavos; only shares above 0.
 * #1994 (proposed): a walkout's unpaid rest is nobody's sale (`saleTotal`), so the holder at the
 * close is never credited it.
 */
export function salesByWaiter(order: Order): Map<string, number> {
  let left: number = saleTotal(order);
  const shares = new Map<string, number>();
  const key = (s: string) => s.toLowerCase();
  const standing = (order.payments ?? [])
    .filter((p) => p.reversal == null)
    .map((p) => ({ p, at: Date.parse(p.created_at) }))
    .sort((a, b) => a.at - b.at || (key(a.p.id) < key(b.p.id) ? -1 : 1));
  for (const { p, at } of standing) {
    const part = Math.min(p.amount, left);
    if (part <= 0) break;
    left -= part;
    const who = waiterAt(order, at);
    if (who !== null) shares.set(who, (shares.get(who) ?? 0) + part);
  }
  const holder = holderAtClose(order);
  if (left > 0 && holder !== null) shares.set(holder, (shares.get(holder) ?? 0) + left);
  return shares;
}

/**
 * For Mi turno's line on a bill two or more people sold: who gave `staffId` the table the last
 * time she took it (`gotFrom`), and who she handed it to the last time she gave it (`gaveTo`), by
 * the counted hand-overs.
 */
export function handOverEnds(
  order: Order,
  staffId: string,
): { gotFrom: string | null; gaveTo: string | null } {
  let holder: string = order.opened_by;
  let gotFrom: string | null = null;
  let gaveTo: string | null = null;
  for (const move of countedHandOvers(order)) {
    if (holder === staffId) gaveTo = move.to;
    if (move.to === staffId) gotFrom = holder;
    holder = move.to;
  }
  return { gotFrom, gaveTo };
}
