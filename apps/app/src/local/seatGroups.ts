import type { Order } from '@tamal/api-client';
import { counts } from '@tamal/money';

/**
 * #1695 (proposed, recommended default, waiter loop r26, design addition): "Juntar cuentas". In
 * Cobrar the waiter picks two or more checks of a split by dish or by seat and they split what
 * they owe in equal parts, also after other checks were paid. Twin of
 * `tamal_pos_core.seat_groups.group_checks`; both read
 * `packages/pos-core/tests/vectors/seat_groups.json`.
 *
 * Nothing new is stored: every dish that belongs only to the chosen checks is shared by all of
 * them (`share_check_ids`, the line's `check` fact, #1618) and the money rules divide those dishes
 * as one pool, once. A check with a payment that stands is never grouped (a payment is never
 * rewritten), a dish shared with a check outside the group keeps its share, and in a split by seat
 * a dish with no seat stays shared by every check.
 */

/** The most checks a dish is shared by (`MAX_SHARE_CHECKS` in the contract). */
export const MAX_GROUP = 20;

export type GroupRefusal =
  'closed' | 'not_split' | 'too_few' | 'not_in_split' | 'check_paid' | 'nothing_to_group';

export interface Grouping {
  refused: GroupRefusal | null;
  /** With `check_paid`: the first chosen check (by `seq`) that has a payment standing. */
  paidCheck: string | null;
  /** Each dish whose share changes, with the chosen checks in canonical id order. */
  shares: Map<string, string[]>;
}

const canonical = (id: string): string => id.toLowerCase();
const byId = (a: string, b: string): number => {
  const [x, y] = [canonical(a), canonical(b)];
  return x < y ? -1 : x > y ? 1 : 0;
};

function refused(reason: GroupRefusal, paidCheck: string | null = null): Grouping {
  return { refused: reason, paidCheck, shares: new Map() };
}

/** What grouping `checkIds` writes on `order`, or why it writes nothing. */
export function groupChecks(order: Order, checkIds: readonly string[]): Grouping {
  if (order.status !== 'open') return refused('closed');
  if (order.split_mode !== 'by_item' && order.split_mode !== 'by_seat') {
    return refused('not_split');
  }
  const group = new Set(checkIds.map(canonical));
  if (group.size !== checkIds.length || group.size < 2 || group.size > MAX_GROUP) {
    return refused('too_few');
  }
  const inSplit = new Map(
    order.checks.filter((c) => c.in_split !== false).map((c) => [canonical(c.id), c]),
  );
  if (![...group].every((id) => inSplit.has(id))) return refused('not_in_split');
  const paid = [
    ...new Set(
      (order.payments ?? [])
        .filter((x) => x.reversal == null)
        .map((x) => canonical(x.check_id))
        .filter((id) => group.has(id)),
    ),
  ];
  if (paid.length > 0) {
    const seqOf = (id: string): number => inSplit.get(id)?.seq ?? 0;
    const first = [...paid].sort((a, b) => seqOf(a) - seqOf(b) || byId(a, b))[0] ?? null;
    return refused('check_paid', inSplit.get(first ?? '')?.id ?? first);
  }
  const ids = [...inSplit.values()]
    .map((c) => c.id)
    .filter((id) => group.has(canonical(id)))
    .sort(byId);
  const bySeat = order.split_mode === 'by_seat';
  let found = false;
  const shares = new Map<string, string[]>();
  for (const line of order.lines ?? []) {
    if (!counts(line)) continue;
    const sharers = line.share_check_ids ?? [];
    // A dish with no seat in a split by seat is shared by every check of the split already.
    if (bySeat && line.seat == null && sharers.length === 0) continue;
    if (![line.check_id, ...sharers].every((id) => group.has(canonical(id)))) continue;
    found = true;
    const now = [...sharers].sort(byId);
    const same = now.length === ids.length && now.every((id, i) => byId(id, ids[i] ?? '') === 0);
    if (!same) shares.set(line.id, ids);
  }
  if (!found) return refused('nothing_to_group');
  return { refused: null, paidCheck: null, shares };
}
