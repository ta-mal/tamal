import type { Check, Order } from '@tamal/api-client';
import { payableChecks } from '../../../local/leftoverChecks';
import { PosError } from '../../../local/orderDocs';
import { groupChecks } from '../../../local/seatGroups';
import { groupBills } from '../../../local/splitDocs';

/**
 * #1695 (proposed, recommended default, waiter loop r26) "Juntar cuentas": the checks of Cobrar
 * that may be joined to split what they owe in equal parts. Only in a split by dish or by seat,
 * only checks of the split that still owe and have no payment standing (what was paid stays as
 * it is: a check with a payment is charged on its own). Offered when two or more qualify and
 * joining them all would still share something.
 */
// TODO: #1704 one payment for two seats ("asiento 1 y 2 juntos"), which needs a payment over several checks.
export function joinable(order: Order, checks: readonly Check[]): Check[] {
  if (order.split_mode !== 'by_item' && order.split_mode !== 'by_seat') return [];
  const paid = new Set(
    (order.payments ?? []).filter((x) => x.reversal == null).map((x) => x.check_id),
  );
  const found = checks.filter(
    (check) => check.in_split !== false && check.totals.due > 0 && !paid.has(check.id),
  );
  if (found.length < 2) return [];
  // Already joined (nothing of theirs left to share): the chip is not offered again.
  const all = groupChecks(
    order,
    found.map((check) => check.id),
  );
  return all.refused === null && all.shares.size > 0 ? found : [];
}

/** What joining the chosen checks would leave each of them owing, or why it cannot be done. */
export type JoinPreview =
  { refused: null; dues: number[]; even: boolean } | { refused: string; dues: []; even: false };

/**
 * The preview is the join itself (`groupBills`) on a copy, so it says what the checks will owe,
 * not a guess: `dues` in the checks' order by number. `even` when they differ by at most the one
 * leftover centavo the money rules hand to the first (a dish one of them shares with a check
 * outside the group stays apart, and then they do not owe the same).
 */
export function joinPreview(order: Order, chosen: readonly string[]): JoinPreview {
  try {
    const joined = groupBills(order, chosen, { by: '', deviceId: '', now: Date.now() });
    const ids = new Set(chosen);
    const dues = payableChecks(joined)
      .filter((check) => ids.has(check.id))
      .map((check) => check.totals.due);
    const even = dues.length >= 2 && Math.max(...dues) - Math.min(...dues) <= 1;
    return { refused: null, dues, even };
  } catch (error) {
    return { refused: error instanceof PosError ? error.code : 'unknown', dues: [], even: false };
  }
}
