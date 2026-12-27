import type { Check, Order } from '@tamal/api-client';
import { counts } from '@tamal/money';

/**
 * #1737 (proposed, recommended default, waiter loop r34, design addition): "cuenta-activa". After
 * a table is split by dish, the waiter taps a check on the Cuentas strip and every dish he adds
 * goes there until he taps another; a seat chip picks the check its seat's dishes are on; "Pasar a
 * Cuenta 2" on a line moves a dish already added. Twin of `tamal_pos_core.active_check`; both read
 * `packages/pos-core/tests/vectors/active_check.json`.
 *
 * Nothing new is stored: the current check is this tablet's choice for the next dish (the dish's
 * `check_id`), and a move is the line's `check` fact with its clock (#172, #1618). A payment is
 * never rewritten (#1695's rule): a dish on a check with a payment standing, or shared with one,
 * never moves; no dish moves onto such a check, and it is never the current one. Only a split by
 * dish has a current check: a split by seat places a dish by its seat (#1289) and an equal split
 * divides everything.
 */

export type MoveRefusal =
  'closed' | 'not_split' | 'line_gone' | 'not_in_split' | 'same_check' | 'line_paid' | 'check_paid';

export interface Move {
  refused: MoveRefusal | null;
  /** With `line_paid` or `check_paid`: the check (first by `seq`) whose payment stands. */
  paidCheck: string | null;
}

const canonical = (id: string): string => id.toLowerCase();
const byId = (a: string, b: string): number => {
  const [x, y] = [canonical(a), canonical(b)];
  return x < y ? -1 : x > y ? 1 : 0;
};

function inSplit(order: Order): Check[] {
  return order.checks
    .filter((c) => c.in_split !== false)
    .sort((a, b) => a.seq - b.seq || byId(a.id, b.id));
}

/** The checks a payment that stands (not reversed) points at, in canonical form. */
function paidChecks(order: Order): Set<string> {
  return new Set(
    (order.payments ?? []).filter((x) => x.reversal == null).map((x) => canonical(x.check_id)),
  );
}

/** True when the Cuentas strip picks the current check: an open order split by dish in 2 or more. */
export function checkPickable(order: Order): boolean {
  return order.status === 'open' && order.split_mode === 'by_item' && inSplit(order).length >= 2;
}

/** The first check of the split that is not paid (the first, if all are): where a dish went. */
export function firstOpenCheck(order: Order): string | null {
  const checks = inSplit(order);
  return (checks.find((c) => c.status !== 'paid') ?? checks[0])?.id ?? null;
}

/** True when `checkId` may be the current check: a check of the split by dish, no payment standing. */
export function canPick(order: Order, checkId: string | null | undefined): boolean {
  if (checkId == null || !checkPickable(order)) return false;
  const id = canonical(checkId);
  return inSplit(order).some((c) => canonical(c.id) === id) && !paidChecks(order).has(id);
}

/**
 * The check a new dish goes on: the current one when it may be picked; else, in a split by dish,
 * the first check that may be (the one the strip lights); else the first not paid. Null only for
 * an order with no check at all.
 */
export function newDishCheck(order: Order, picked: string | null | undefined): string | null {
  if (picked != null && canPick(order, picked)) {
    return inSplit(order).find((c) => canonical(c.id) === canonical(picked))?.id ?? picked;
  }
  if (checkPickable(order)) {
    const first = inSplit(order).find((c) => canPick(order, c.id));
    if (first !== undefined) return first.id;
  }
  return firstOpenCheck(order);
}

/**
 * The check a seat belongs to in a split by dish: the one that holds every dish of that seat no
 * other check shares. Null when the order has no current check, the seat has no such dish, its
 * dishes sit on two or more checks, or that check may not be picked (a payment stands).
 */
export function seatHome(order: Order, seat: number | null | undefined): string | null {
  if (seat == null || !checkPickable(order)) return null;
  const homes = new Map<string, string>();
  for (const line of order.lines ?? []) {
    if (!counts(line) || line.seat !== seat || (line.share_check_ids ?? []).length > 0) continue;
    homes.set(canonical(line.check_id), line.check_id);
  }
  if (homes.size !== 1) return null;
  const [home] = [...homes.values()];
  return home !== undefined && canPick(order, home) ? home : null;
}

/**
 * Whether "Pasar a" may put the dish `lineId` whole on the check `to`, or why not. A dish some
 * checks share goes whole onto `to` (its share ends), also when `to` is one of them.
 */
export function moveRefusal(order: Order, lineId: string, to: string): Move {
  const no = (refused: MoveRefusal, paidCheck: string | null = null): Move => ({
    refused,
    paidCheck,
  });
  if (order.status !== 'open') return no('closed');
  if (order.split_mode !== 'by_item') return no('not_split');
  const line = (order.lines ?? []).find((x) => canonical(x.id) === canonical(lineId));
  if (line === undefined || !counts(line)) return no('line_gone');
  const target = inSplit(order).find((c) => canonical(c.id) === canonical(to));
  if (target === undefined) return no('not_in_split');
  const shares = line.share_check_ids ?? [];
  if (canonical(line.check_id) === canonical(to) && shares.length === 0) return no('same_check');
  const paid = paidChecks(order);
  const seqOf = new Map(order.checks.map((c) => [canonical(c.id), c.seq]));
  const held = [...new Set([line.check_id, ...shares].map(canonical))]
    .filter((id) => paid.has(id))
    .sort((a, b) => (seqOf.get(a) ?? 0) - (seqOf.get(b) ?? 0) || byId(a, b));
  const first = held[0];
  if (first !== undefined) {
    return no('line_paid', order.checks.find((c) => canonical(c.id) === first)?.id ?? first);
  }
  if (paid.has(canonical(to))) return no('check_paid', target.id);
  return { refused: null, paidCheck: null };
}
