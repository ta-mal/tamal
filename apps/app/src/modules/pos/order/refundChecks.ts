import type { Check, Order, OrderLine, Payment } from '@tamal/api-client';
import { S } from '../../../strings';
import { seatCheckName } from './seatChecks';

/**
 * #2019 (proposed, recommended default, waiter loop r104): which check a dish and a payment of a
 * closed bill belong to, so "Devolver un platillo" on a bill split into checks names the seat and
 * the check on each chip and gives the money back on the payment of the dish's own check. Read
 * from the order as it stands: nothing new is stored or synced.
 */

const key = (id: string): string => id.toLowerCase();

/** True when the bill has two or more checks: the chips then name the check. */
export function billSplit(order: Order): boolean {
  return order.checks.length >= 2;
}

/** The name the bill gives a check: "Asiento 5" in a split by seat (#1321), else "Cuenta 2". */
export function refundCheckName(order: Order, check: Check): string {
  return seatCheckName(order, check) ?? S.pos.split.checkAlone(check.seq);
}

function checkById(order: Order, id: string): Check | undefined {
  return order.checks.find((c) => key(c.id) === key(id));
}

/**
 * The checks a dish was charged on, canonical ids: its own check; the checks that share it
 * (#1618); every check of the split for a dish with no seat in a split by seat (#1289) and for
 * every dish of an equal split.
 */
export function lineCheckIds(order: Order, line: OrderLine): string[] {
  // an equal split divides the bill over every check, as the money rules do
  if (order.split_mode === 'equal') return order.checks.map((c) => key(c.id));
  const inSplit = order.checks.filter((c) => c.in_split !== false).map((c) => key(c.id));
  const shares = line.share_check_ids ?? [];
  if (shares.length > 1) return shares.map(key);
  if (order.split_mode === 'by_seat' && line.seat == null) return inSplit;
  return [key(line.check_id)];
}

/**
 * The second line of a dish chip: "Asiento 5 · Cuenta 2", "Asiento 5" (a bill of one check, or a
 * check named for that seat), "Cuenta 2", "½ en cada cuenta"; null when there is nothing to say.
 */
export function dishWhere(order: Order, line: OrderLine): string | null {
  const parts: string[] = [];
  const seat = line.seat == null ? null : S.pos.item.seatN(line.seat);
  if (seat !== null) parts.push(seat);
  if (billSplit(order) && order.split_mode !== 'equal') {
    const ids = lineCheckIds(order, line);
    const [only] = ids;
    if (ids.length > 1) parts.push(S.pos.split.sharedIn(ids.length));
    else if (only !== undefined) {
      const check = checkById(order, only);
      const name = check === undefined ? null : refundCheckName(order, check);
      if (name !== null && name !== seat) parts.push(name);
    }
  }
  return parts.length === 0 ? null : S.pos.refund.where(parts);
}

/** The second line of a payment chip on a split bill: "Cuenta 2"; null on a bill of one check. */
export function paymentWhere(order: Order, payment: Payment): string | null {
  if (!billSplit(order)) return null;
  const check = checkById(order, payment.check_id);
  return check === undefined ? null : refundCheckName(order, check);
}

/** The checks the chosen dishes were charged on, canonical ids. */
export function chosenChecks(order: Order, lineIds: readonly string[]): Set<string> {
  const lines = new Map((order.lines ?? []).map((l) => [l.id, l]));
  const out = new Set<string>();
  for (const id of lineIds) {
    const line = lines.get(id);
    if (line !== undefined) for (const c of lineCheckIds(order, line)) out.add(c);
  }
  return out;
}

/**
 * The payment preselected among `payments` (those with something left to give back): the only
 * one; on a bill of one check the last card payment, else the last one (#1679); on a split bill
 * the one payment of the chosen dishes' check, and none before a dish is chosen, with several
 * payments on that check, or with none there, so money never goes back on another family's card
 * unasked.
 */
export function preselectedPayment(
  order: Order,
  payments: readonly Payment[],
  lineIds: readonly string[],
): Payment | null {
  if (payments.length <= 1) return payments[0] ?? null;
  if (!billSplit(order)) {
    return [...payments].reverse().find((p) => p.method === 'card') ?? payments.at(-1) ?? null;
  }
  const checks = chosenChecks(order, lineIds);
  const on = payments.filter((p) => checks.has(key(p.check_id)));
  return on.length === 1 ? (on[0] ?? null) : null;
}

/**
 * The question asked before giving money back on a payment of another check than one of the
 * chosen dishes was charged on (the only payment left included: it may be another family's), or
 * null when there is nothing to ask (a bill of one check, no dish chosen, or every chosen dish was
 * charged on the payment's check). `key` names what was asked, so an answer holds only for this
 * payment and these checks.
 */
export function otherCheckQuestion(
  order: Order,
  payments: readonly Payment[],
  payment: Payment | null,
  lineIds: readonly string[],
  chipText: (payment: Payment) => string,
): { text: string; key: string } | null {
  if (payment === null || !billSplit(order)) return null;
  const paidOn = key(payment.check_id);
  const lines = new Map((order.lines ?? []).map((l) => [l.id, l]));
  const strays = lineIds.filter((id) => {
    const line = lines.get(id);
    return line !== undefined && !lineCheckIds(order, line).includes(paidOn);
  });
  if (strays.length === 0) return null;
  const checks = chosenChecks(order, lineIds);
  const names = order.checks
    .filter((c) => checks.has(key(c.id)))
    .sort((a, b) => a.seq - b.seq)
    .map((c) => S.pos.split.inCheck(refundCheckName(order, c)));
  const where =
    names.length <= 1
      ? (names[0] ?? '')
      : `${names.slice(0, -1).join(', ')} y ${names.at(-1) ?? ''}`;
  const own = payments.filter((p) => checks.has(key(p.check_id)));
  const [ownOnly] = own;
  const paidWith = checks.size === 1 && own.length === 1 && ownOnly ? chipText(ownOnly) : null;
  const check = checkById(order, payment.check_id);
  const chosen =
    check === undefined
      ? chipText(payment)
      : S.pos.refund.paymentOf(chipText(payment), refundCheckName(order, check));
  return {
    text: S.pos.refund.otherCheck(lineIds.length > 1, where, paidWith, chosen),
    key: `${payment.id}|${[...checks].sort().join(',')}`,
  };
}

/**
 * The dishes in the order a split bill reads them: by check (a shared dish after the checks), then
 * by seat (no seat first), then as the order has them. A bill of one check keeps the order's order.
 */
export function byCheck<T extends { lineId: string }>(order: Order, rows: readonly T[]): T[] {
  if (!billSplit(order)) return [...rows];
  const lines = new Map((order.lines ?? []).map((l) => [l.id, l]));
  const seqOf = new Map(order.checks.map((c) => [key(c.id), c.seq]));
  const rank = (row: T): [number, number] => {
    const line = lines.get(row.lineId);
    if (line === undefined) return [Number.MAX_SAFE_INTEGER, 0];
    const ids = lineCheckIds(order, line);
    const [only] = ids;
    const seq = ids.length === 1 && only !== undefined ? (seqOf.get(only) ?? 0) : 1000;
    return [seq, line.seat ?? 0];
  };
  return rows
    .map((row, index) => ({ row, index, rank: rank(row) }))
    .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.index - b.index)
    .map((each) => each.row);
}
