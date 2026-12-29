import type { Check, Order, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';

/**
 * #2018 (proposed, recommended default, waiter loop r103, design addition to 08 section 5.5):
 * "Dividir" after a check was paid, and a dish "al centro". Twin of `tamal_pos_core.regroup`;
 * both read `packages/pos-core/tests/vectors/regroup.json`.
 *
 * A family lunch: the grandparents pay their check first, then the other seats regroup by family
 * and share a flan. The split sheet's "Por platillo" still works on what is not paid:
 * - a check with a payment that stands, and every dish on it or shared with it, stays exactly as
 *   it is (a payment is never rewritten): such a dish never moves, no dish moves onto or is shared
 *   with such a check, and the check keeps its id and its number;
 * - the other dishes go on any check with no payment standing, whole or shared ("Compartir"; the
 *   money rules divide a shared dish evenly, the first check by `seq` taking the leftover
 *   centavos);
 * - a check left with no dish drops when it comes after every check that must stay (one a payment
 *   points at, a reversed one too, or one sharing a dish with a paid check); an empty check before
 *   one of those is refused. Before any payment that is every empty check.
 *
 * Refused after a cobro: an equal split, a cobro on a check the split no longer has (a manager's),
 * a split by seat that still has a dish with no seat and no share (the split shares it with the
 * paid check), and a check paid in part.
 *
 * A new dish with no seat ("Mesa", al centro) on a split by dish or by seat is shared by every
 * check of the split with no payment standing (`centerChecks`); before any payment a split by
 * seat shares it already, so it needs no share. Nothing new is stored.
 */

export type RegroupRefusal =
  | 'closed'
  | 'not_split'
  | 'paid_outside'
  | 'seat_shared'
  | 'check_owing'
  | 'invalid_parts'
  | 'drops_paid'
  | 'line_paid'
  | 'check_paid'
  | 'line_without_check'
  | 'empty_check';

export interface RegroupPlan {
  refused: RegroupRefusal | null;
  /** The number in the sheet of the check a refusal names (the paid one, or the empty one). */
  seq: number | null;
  /** How many checks the split has once the empty ones drop. */
  count: number;
  /** Each counting dish: its check number and the numbers that share it (none: its own). */
  places: Map<string, [number, number[]]>;
}

/** The most checks a split has (`MAX_CHECKS` in `splitDocs.ts`). */
const MAX_CHECKS = 20;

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
function standing(order: Order): Set<string> {
  return new Set(
    (order.payments ?? []).filter((x) => x.reversal == null).map((x) => canonical(x.check_id)),
  );
}

function holders(line: OrderLine): string[] {
  return [...new Set([line.check_id, ...(line.share_check_ids ?? [])].map(canonical))];
}

const refused = (reason: RegroupRefusal, seq: number | null = null): RegroupPlan => ({
  refused: reason,
  seq,
  count: 0,
  places: new Map(),
});

/** Why the split sheet cannot split this order at all, or null. */
export function regroupBlocked(
  order: Order,
): { refused: RegroupRefusal; seq: number | null } | null {
  if (order.status !== 'open') return { refused: 'closed', seq: null };
  const paid = standing(order);
  if (paid.size === 0) return null;
  if (order.split_mode !== 'by_item' && order.split_mode !== 'by_seat') {
    return { refused: 'not_split', seq: null };
  }
  // A payment (a reversed one too) on a check the split dropped (`in_split: false`): a new split
  // would drop the check a payment points at, and a cobro there is a manager's to settle.
  const kept = new Set(inSplit(order).map((c) => canonical(c.id)));
  if ((order.payments ?? []).some((x) => !kept.has(canonical(x.check_id)))) {
    return { refused: 'paid_outside', seq: null };
  }
  if (
    order.split_mode === 'by_seat' &&
    (order.lines ?? []).some(
      (x) => counts(x) && x.seat == null && (x.share_check_ids ?? []).length === 0,
    )
  ) {
    return { refused: 'seat_shared', seq: null };
  }
  const owing = inSplit(order).findIndex((c) => paid.has(canonical(c.id)) && c.status !== 'paid');
  return owing < 0 ? null : { refused: 'check_owing', seq: owing + 1 };
}

/**
 * The checks of the sheet that must stay where they are, by number: one a payment points at (a
 * reversed one too) or one sharing a dish with a paid check. And the dishes that stay as they are
 * (on a paid check or shared with one). For the sheet: no chip moves those dishes, and the count
 * never goes under the last such check.
 */
export function heldInSplit(order: Order): {
  pinned: Set<number>;
  paid: Set<number>;
  frozen: Set<string>;
} {
  const position = new Map(inSplit(order).map((c, i) => [canonical(c.id), i + 1]));
  const paidIds = standing(order);
  const at = (ids: Iterable<string>): number[] =>
    [...ids].flatMap((id) => {
      const n = position.get(canonical(id));
      return n === undefined ? [] : [n];
    });
  const frozen = new Set<string>();
  const pinned = new Set(at((order.payments ?? []).map((x) => x.check_id)));
  for (const line of (order.lines ?? []).filter(counts)) {
    const held = holders(line);
    if (held.some((id) => paidIds.has(id))) {
      frozen.add(line.id);
      for (const n of at(held)) pinned.add(n);
    }
  }
  return { pinned, paid: new Set(at(paidIds)), frozen };
}

/**
 * What the split sheet's "Por platillo" saves for `count` checks, each dish on the check number
 * `placement` gives or shared by the check numbers `shares` gives, or why not.
 */
export function regroupPlan(
  order: Order,
  count: number,
  placement: Readonly<Record<string, number>>,
  shares: Readonly<Record<string, readonly number[]>>,
): RegroupPlan {
  const stop = regroupBlocked(order);
  if (stop !== null) return refused(stop.refused, stop.seq);
  if (!Number.isInteger(count) || count < 2 || count > MAX_CHECKS) return refused('invalid_parts');
  const checks = inSplit(order);
  const position = new Map(checks.map((c, i) => [canonical(c.id), i + 1]));
  const { pinned, paid, frozen } = heldInSplit(order);
  const beyond = [...pinned].filter((n) => n > count).sort((a, b) => a - b);
  if (beyond[0] !== undefined) return refused('drops_paid', beyond[0]);
  const chosen = new Map<string, [number, number[]]>();
  for (const line of (order.lines ?? []).filter(counts)) {
    const asked = [...(shares[line.id] ?? [])];
    if (frozen.has(line.id)) {
      const shareNow = (line.share_check_ids ?? [])
        .map((id) => position.get(canonical(id)) ?? 0)
        .sort((a, b) => a - b);
      const now: [number, number[]] = [
        position.get(canonical(line.check_id)) ?? 0,
        shareNow.length > 1 ? shareNow : [],
      ];
      const sortedAsk = [...asked].sort((a, b) => a - b);
      const same =
        sortedAsk.length > 0
          ? sortedAsk.length === now[1].length && sortedAsk.every((s, i) => s === now[1][i])
          : now[1].length === 0 && placement[line.id] === now[0];
      // A holder the split dropped (0) cannot be kept in a new split: the dish stays.
      if (!same || now[0] === 0 || now[1].includes(0)) {
        const held = holders(line)
          .map((id) => position.get(id) ?? 0)
          .filter((n) => paid.has(n));
        return refused('line_paid', Math.min(...held));
      }
      chosen.set(line.id, now);
      continue;
    }
    let targets: number[];
    if (asked.length > 0) {
      const seqs = [...new Set(asked)].sort((a, b) => a - b);
      const inRange = seqs.every((s) => Number.isInteger(s) && s >= 1 && s <= count);
      if (seqs.length < 2 || seqs.length !== asked.length || !inRange) {
        return refused('line_without_check');
      }
      targets = seqs;
      chosen.set(line.id, [seqs[0] ?? 1, seqs]);
    } else {
      const seq = placement[line.id];
      if (seq === undefined || !Number.isInteger(seq) || seq < 1 || seq > count) {
        return refused('line_without_check');
      }
      targets = [seq];
      chosen.set(line.id, [seq, []]);
    }
    const onPaid = targets.filter((n) => paid.has(n));
    if (onPaid.length > 0) return refused('check_paid', Math.min(...onPaid));
  }
  const used = new Set(pinned);
  for (const [home, together] of chosen.values()) {
    used.add(home);
    for (const n of together) used.add(n);
  }
  const lastPinned = Math.max(0, ...pinned);
  const empty = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !used.has(n));
  const early = empty.find((n) => n <= lastPinned);
  if (early !== undefined) return refused('empty_check', early);
  const renumber = new Map<number, number>();
  for (let n = 1; n <= count; n += 1) if (used.has(n)) renumber.set(n, renumber.size + 1);
  if (renumber.size < 2) return refused('empty_check', empty[0] ?? null);
  const to = (n: number): number => renumber.get(n) ?? n;
  const places = new Map<string, [number, number[]]>();
  for (const [id, [home, together]] of chosen) places.set(id, [to(home), together.map(to)]);
  return { refused: null, seq: null, count: renumber.size, places };
}

/**
 * The checks a new dish with no seat is shared by, in canonical id order: every check of a split
 * by dish or by seat with no payment standing, when there are two or more. Empty when it is no
 * share: not split by dish or seat, a split by seat with no payment (the split shares it already),
 * or fewer than two such checks (it goes whole on the one left).
 */
export function centerChecks(order: Order): string[] {
  if (order.status !== 'open') return [];
  if (order.split_mode !== 'by_item' && order.split_mode !== 'by_seat') return [];
  const paid = standing(order);
  if (order.split_mode === 'by_seat' && paid.size === 0) return [];
  const free = inSplit(order)
    .filter((c) => !paid.has(canonical(c.id)))
    .map((c) => c.id)
    .sort(byId);
  return free.length >= 2 ? free : [];
}
