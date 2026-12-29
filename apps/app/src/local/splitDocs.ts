import type { Check, Order, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import {
  type Actor,
  eventOf,
  instantOf,
  noTotals,
  PosError,
  requireOpen,
  saved,
  uuidv7,
} from './orderDocs';
import { heldInSplit, regroupBlocked, regroupPlan } from './regroup';
import { groupChecks } from './seatGroups';

/**
 * Splitting a table's bill into checks (#172), as pure functions like `orderDocs.ts`.
 *
 * - Equal parts: the order's `total`, `tax` and `discount` are each divided by the number of
 *   checks and the first checks take the leftover centavos (contract money rule 10, computed by
 *   `@tamal/money`; nothing is divided here).
 * - By item: each dish sits on one check and each check sums its own dishes (rule 9).
 * - A payment is never rewritten and a split is one fact that is replaced whole, so once any
 *   payment exists (even a reversed one) equal parts, by seat and "Volver a una cuenta" cannot
 *   change it: what was paid would no longer line up with what the checks owe. #2018: a split by
 *   dish (or by seat) may still be regrouped by dish when every check a payment stands on is paid
 *   in full; those checks keep their number, their dishes and their total (`regroup.ts`).
 */

/** More than this many checks does not fit on a tablet screen or a table. */
export const MAX_CHECKS = 20;

/**
 * True when a payment that stands (not reversed) points at a check: the split is then fixed. A
 * reversed payment moves no money, so a table whose payment was undone can be split (#1301).
 */
export function splitLocked(order: Order): boolean {
  return (order.payments ?? []).some((payment) => payment.reversal == null);
}

/**
 * #2018: true when the split sheet can change nothing: a cobro stands and what is not paid cannot
 * be regrouped either (an equal split, a split by seat sharing a dish with the paid check, a check
 * paid in part: `regroupBlocked`). After a cobro only `splitByItem` changes the split; equal parts,
 * "Por asiento" and "Volver a una cuenta" stay refused (`split_locked`).
 */
export function splitFixed(order: Order): boolean {
  return splitLocked(order) && regroupBlocked(order) !== null;
}

/**
 * True when a split into `count` checks would drop a check that a reversed payment still points
 * at: the server keeps such a check outside the split and flags the order (contract 5.3), so the
 * tablet does not make that split.
 */
function dropsPaidCheck(order: Order, count: number): boolean {
  const all = seqOrdered(order);
  // A new split keeps the first `count` checks of the split and leaves out every other one,
  // those the server already kept outside the split too (`checksOf`).
  const dropped = new Set([
    ...all.filter((check) => check.in_split === false).map((check) => check.id),
    ...all
      .filter((check) => check.in_split !== false)
      .slice(count)
      .map((check) => check.id),
  ]);
  return (order.payments ?? []).some((payment) => dropped.has(payment.check_id));
}

/** The seq of the check each counting dish sits on now (1 when the order is not split by dish). */
export function currentPlacement(order: Order): Record<string, number> {
  const seqOf = new Map(order.checks.map((check) => [check.id, check.seq]));
  return Object.fromEntries(
    (order.lines ?? []).filter(counts).map((line) => [line.id, seqOf.get(line.check_id) ?? 1]),
  );
}

/**
 * #1618: the check numbers of every counting dish that checks share now, in `seq` order (none
 * unless the order is split by dish or by seat).
 */
export function currentShares(order: Order): Record<string, number[]> {
  if (order.split_mode !== 'by_item' && order.split_mode !== 'by_seat') return {};
  const seqOf = new Map(order.checks.map((check) => [check.id, check.seq]));
  const found: Record<string, number[]> = {};
  for (const line of (order.lines ?? []).filter(counts)) {
    const seqs = (line.share_check_ids ?? []).map((check) => seqOf.get(check) ?? 0);
    if (seqs.length > 1) found[line.id] = seqs.sort((a, b) => a - b);
  }
  return found;
}

/**
 * #1618: the split sheet's rows in "Compartir": what the person chose for a dish (null: they
 * stopped sharing it), else what the order holds; check numbers past `count` drop out. A row may
 * hold one check while the person picks the next; a saved share left with one is no share.
 */
export function placeShares(
  order: Order,
  picked: Readonly<Record<string, readonly number[] | null>>,
  count: number,
): Record<string, number[]> {
  const stored = currentShares(order);
  const rows: Record<string, number[]> = {};
  for (const line of countedLines(order)) {
    const choice = picked[line.id];
    if (choice === null) continue;
    const seqs = (choice ?? stored[line.id] ?? []).filter((seq) => seq <= count);
    if (choice !== undefined ? seqs.length > 0 : seqs.length > 1) {
      rows[line.id] = [...seqs].sort((a, b) => a - b);
    }
  }
  return rows;
}

/**
 * What the split sheet holds as the person's choices when it opens: none. Every dish is placed
 * by `placeDishes` from where the order holds it, so a dish another tablet moves or changes
 * later follows that move instead of an old snapshot taken at opening (#964).
 */
export function openingChoices(): Record<string, number> {
  return {};
}

/**
 * The check number for every counting dish in the split sheet: what the person chose for it, else
 * what they chose for the dish it replaces, else what they chose for any dish of the same family
 * (two tablets changed one dish into two), else where the order holds it now (a dish that came
 * or changed on another tablet after the sheet opened), else check 1. With `checks` given, a
 * dish that would sit past the last check goes to check 1.
 */
export function placeDishes(
  order: Order,
  picked: Readonly<Record<string, number>>,
  checks?: number,
): Record<string, number> {
  const stored =
    order.split_mode === 'by_item' || order.split_mode === 'by_seat' ? currentPlacement(order) : {};
  const lines = order.lines ?? [];
  const byId = new Map(lines.map((line) => [line.id, line]));
  // The dishes this one replaced, nearest first (A -> B -> C), however many tablets changed it
  // since the sheet opened. `seen` stops a chain that loops back on itself.
  const chain = (line: OrderLine): OrderLine[] => {
    const seen = new Set<string>();
    const found: OrderLine[] = [];
    for (let at: OrderLine | undefined = line; at !== undefined && !seen.has(at.id);) {
      seen.add(at.id);
      found.push(at);
      at = at.replaces_line_id == null ? undefined : byId.get(at.replaces_line_id);
    }
    return found;
  };
  const rootOf = new Map(lines.map((line) => [line.id, chain(line).at(-1)?.id ?? line.id]));
  const chosen = (line: OrderLine): number | undefined => {
    for (const at of chain(line)) {
      const seq = picked[at.id];
      if (seq !== undefined) return seq;
    }
    const family = rootOf.get(line.id);
    for (const other of lines) {
      const seq = picked[other.id];
      if (seq !== undefined && rootOf.get(other.id) === family) return seq;
    }
    return undefined;
  };
  const fit = (seq: number) => (checks !== undefined && seq > checks ? 1 : seq);
  return Object.fromEntries(
    lines.filter(counts).map((line) => [line.id, fit(chosen(line) ?? stored[line.id] ?? 1)]),
  );
}

/**
 * #1201 "Por asiento" (design 08 section 5.5): one check per seat in use, in seat order, each dish
 * on the check of its seat. Seats 1 and 3 make checks 1 and 2. `shared` are the dishes with no
 * seat: `splitBySeat` saves the split as `by_seat` (#1289), where the money rules divide them
 * evenly between the checks (the extra centavo to the first). Null with fewer than two seats in
 * use, or more than `MAX_CHECKS`.
 */
export function seatSplit(
  order: Order,
): { count: number; placement: Record<string, number>; shared: OrderLine[] } | null {
  const live = countedLines(order);
  const seats = [
    ...new Set(live.map((line) => line.seat).filter((seat): seat is number => seat != null)),
  ].sort((a, b) => a - b);
  if (seats.length < 2 || seats.length > MAX_CHECKS) return null;
  const placement: Record<string, number> = {};
  for (const line of live) {
    if (line.seat != null) placement[line.id] = seats.indexOf(line.seat) + 1;
  }
  return { count: seats.length, placement, shared: live.filter((line) => line.seat == null) };
}

function requireChangeable(order: Order, count: number): void {
  requireOpen(order);
  if (splitLocked(order)) {
    throw new PosError('split_locked', 'the order already has a payment: its split is fixed');
  }
  if (dropsPaidCheck(order, count)) {
    throw new PosError('split_locked', 'a reversed payment points at a check this split drops');
  }
}

function countedLines(order: Order): OrderLine[] {
  return (order.lines ?? []).filter(counts);
}

function seqOrdered(order: Order): Check[] {
  return [...order.checks].sort((a, b) => a.seq - b.seq);
}

/**
 * The first `count` checks of the order kept (same ids) and new ones made after them, numbered
 * 1..count. Nothing points at a dropped check: the caller moves every line first.
 */
function checksOf(order: Order, count: number, actor: Actor, equal: boolean): Check[] {
  const kept = seqOrdered(order).filter((c) => c.in_split !== false);
  return Array.from({ length: count }, (_, index) => {
    const seq = index + 1;
    const old = kept[index];
    return {
      id: old?.id ?? uuidv7(actor.now),
      seq,
      label: old?.label ?? null,
      equal_part: equal ? { part: seq, parts: count } : null,
      in_split: true,
      status: 'open',
      fiscal_status: old?.fiscal_status ?? 'none',
      totals: noTotals(),
    } satisfies Check;
  });
}

/**
 * A new clock for a fact: the device's time, but at least 1 ms after the clock it replaces
 * (contract section 5, client rule 3), so a device whose clock runs behind still wins over the
 * value it saw, never loses to it.
 */
function later(previous: string | null | undefined, now: number): string {
  const before = previous == null ? Number.NaN : Date.parse(previous);
  return instantOf(Number.isNaN(before) ? now : Math.max(now, before + 1));
}

function resplit(
  order: Order,
  mode: 'none' | 'by_item' | 'equal' | 'by_seat',
  checks: Check[],
  placement: (line: OrderLine) => string,
  actor: Actor,
  /** #1618: the checks that share a dish (two or more, its check among them); none: no share. */
  sharing: (line: OrderLine) => string[] = () => [],
): Order {
  const at = instantOf(actor.now);
  const lines = (order.lines ?? []).map((line) => {
    const checkId = placement(line);
    // The server keeps the ids in order (contract `share_check_ids`); so does the tablet.
    const shares = sharing(line).sort();
    const before = line.share_check_ids ?? [];
    const sameShares = shares.length === before.length && shares.every((x, i) => x === before[i]);
    return checkId === line.check_id && sameShares
      ? line
      : {
          ...line,
          check_id: checkId,
          share_check_ids: shares,
          changed_at: { ...line.changed_at, check: later(line.changed_at?.check, actor.now) },
        };
  });
  return saved(
    order,
    at,
    {
      split_mode: mode,
      checks,
      lines,
      changed_at: { ...order.changed_at, split: later(order.changed_at?.split, actor.now) },
    },
    [eventOf('split_changed', actor, at, { split_mode: mode, checks: checks.length })],
  );
}

/** The order divided in `parts` equal checks, 2 to `MAX_CHECKS`. Re-splitting needs no payment yet. */
export function splitEqual(order: Order, parts: number, actor: Actor): Order {
  requireChangeable(order, parts);
  if (!Number.isInteger(parts) || parts < 2 || parts > MAX_CHECKS) {
    throw new PosError('invalid_parts', `an equal split has 2 to ${MAX_CHECKS} parts`);
  }
  if (countedLines(order).length === 0) {
    throw new PosError('nothing_to_split', 'the order has no dish to split');
  }
  const checks = checksOf(order, parts, actor, true);
  const home = checks[0]?.id ?? '';
  // Every dish is shared by all parts: they all stay on check 1.
  return resplit(order, 'equal', checks, () => home, actor);
}

/**
 * Each dish on the check number given (1..`count`). Every dish needs a check and every check
 * needs a dish. Dishes that no longer count (voided, replaced) follow check 1.
 *
 * #1618 (proposed, recommended default): `shares` gives a dish two or more checks that share it
 * in equal parts (the money rules divide it, the first by `seq` taking the leftover centavos);
 * the dish's own check is then the first of them, whatever `placement` says.
 */
export function splitByItem(
  order: Order,
  count: number,
  placement: ReadonlyMap<string, number>,
  actor: Actor,
  shares: ReadonlyMap<string, readonly number[]> = new Map(),
): Order {
  // #2018: after a cobro the dishes not paid may still be regrouped (`regroupPlan`); a paid check
  // and every dish on it or shared with it stay exactly as they are.
  const afterPay = splitLocked(order);
  // A check any payment points at (a reversed one too) stays, even with no dish left.
  const held = (order.payments ?? []).length > 0 ? heldInSplit(order) : null;
  if (afterPay) {
    requireOpen(order);
    const plan = regroupPlan(
      order,
      count,
      Object.fromEntries(placement),
      Object.fromEntries(shares),
    );
    if (plan.refused !== null) {
      const own = ['invalid_parts', 'line_without_check', 'empty_check'].includes(plan.refused);
      throw new PosError(
        own ? plan.refused : `regroup_${plan.refused}`,
        `this split cannot change after a cobro: ${plan.refused} (check ${String(plan.seq)})`,
      );
    }
    // The sheet drops the empty checks before it saves (`regroupPlan`'s count).
    if (plan.count !== count) throw new PosError('empty_check', 'a check has no dish');
  } else {
    requireChangeable(order, count);
  }
  if (!Number.isInteger(count) || count < 2 || count > MAX_CHECKS) {
    throw new PosError('invalid_parts', `a split has 2 to ${MAX_CHECKS} checks`);
  }
  const live = countedLines(order);
  const used = new Set<number>();
  const inRange = (seq: number | undefined): seq is number =>
    seq !== undefined && Number.isInteger(seq) && seq >= 1 && seq <= count;
  const sharedSeqs = new Map<string, number[]>();
  for (const line of live) {
    const shared = shares.get(line.id);
    if (shared !== undefined) {
      const seqs = [...new Set(shared)].sort((a, b) => a - b);
      if (seqs.length < 2 || seqs.length !== shared.length || !seqs.every(inRange)) {
        throw new PosError('line_without_check', `dish ${line.name} needs two checks to share it`);
      }
      for (const seq of seqs) used.add(seq);
      sharedSeqs.set(line.id, seqs);
      continue;
    }
    const seq = placement.get(line.id);
    if (!inRange(seq)) {
      throw new PosError('line_without_check', `dish ${line.name} has no check`);
    }
    used.add(seq);
  }
  if (live.length === 0) throw new PosError('nothing_to_split', 'the order has no dish to split');
  for (let seq = 1; seq <= count; seq += 1) {
    // #2018: a check that must stay (a payment points at it) may be left with no dish.
    if (!used.has(seq) && held?.pinned.has(seq) !== true) {
      throw new PosError('empty_check', `check ${String(seq)} has no dish`);
    }
  }
  const checks = checksOf(order, count, actor, false);
  const idOf = (seq: number): string => checks[seq - 1]?.id ?? '';
  // #2018: a paid check keeps its id, number, label and fiscal status (`checksOf` keeps the first
  // checks by number, and `regroupPlan` refused a count that would drop one).
  // A dish that no longer counts follows check 1: it never decides where anything is billed.
  // TODO: #2024 after a cobro a voided line keeps its check if it stays (check 1 may be paid).
  const result = resplit(
    order,
    'by_item',
    checks,
    (line) =>
      idOf(counts(line) ? (sharedSeqs.get(line.id)?.[0] ?? placement.get(line.id) ?? 1) : 1),
    actor,
    (line) => (sharedSeqs.get(line.id) ?? []).map(idOf),
  );
  if (afterPay) refusePaidChanged(order, result);
  return result;
}

/**
 * #2018: the last word on a split after a cobro: every check with a payment standing owes what it
 * owed, to the centavo (an order-wide discount, say, never moves on to it). Otherwise refused.
 */
function refusePaidChanged(before: Order, after: Order): void {
  const standing = new Set(
    (before.payments ?? []).filter((x) => x.reversal == null).map((x) => x.check_id),
  );
  for (const check of before.checks) {
    if (!standing.has(check.id)) continue;
    const now = after.checks.find((c) => c.id === check.id);
    if (now?.totals.total !== check.totals.total || now.seq !== check.seq) {
      throw new PosError('regroup_paid_moved', 'the split would change what a paid check owes');
    }
  }
}

/**
 * #1289 "Por asiento": one check per seat in use, each seated dish on its seat's check, and the
 * dishes with no seat shared by all the checks (the money rules divide their total, IVA and
 * discount evenly, the extra centavo to the first checks). They stay on check 1 as their home.
 */
export function splitBySeat(order: Order, actor: Actor): Order {
  const found = seatSplit(order);
  if (found === null) {
    throw new PosError('invalid_parts', 'a split by seat needs two or more seats in use');
  }
  requireChangeable(order, found.count);
  const checks = checksOf(order, found.count, actor, false);
  const idOf = (seq: number): string => checks[seq - 1]?.id ?? '';
  return resplit(
    order,
    'by_seat',
    checks,
    (line) => idOf(counts(line) ? (found.placement[line.id] ?? 1) : 1),
    actor,
  );
}

/**
 * #1695 (proposed, recommended default, waiter loop r26) "Juntar cuentas": the chosen checks split
 * what they owe in equal parts, also after other checks were paid. Every dish that belongs only to
 * them becomes shared by all of them (`groupChecks` in `seatGroups.ts`, the server's twin), so the
 * split itself, every payment and every paid check stay as they are; the money rules divide the
 * group's dishes once. Refused (`group_<reason>`) when a chosen check has a payment standing, the
 * split is equal or single, or the checks hold no dish of their own. A group already made is the
 * order unchanged.
 */
export function groupBills(order: Order, checkIds: readonly string[], actor: Actor): Order {
  requireOpen(order);
  const found = groupChecks(order, checkIds);
  if (found.refused !== null) {
    throw new PosError(
      `group_${found.refused}`,
      `these checks cannot be grouped: ${found.refused}`,
    );
  }
  if (found.shares.size === 0) return order;
  const at = instantOf(actor.now);
  const lines = (order.lines ?? []).map((line) => {
    const shares = found.shares.get(line.id);
    return shares === undefined
      ? line
      : {
          ...line,
          share_check_ids: shares,
          changed_at: { ...line.changed_at, check: later(line.changed_at?.check, actor.now) },
        };
  });
  const chosen = new Set(checkIds.map((id) => id.toLowerCase()));
  const grouped = seqOrdered(order)
    .filter((check) => chosen.has(check.id.toLowerCase()))
    .map((check) => check.seq);
  const inSplit = order.checks.filter((check) => check.in_split !== false).length;
  return saved(order, at, { lines }, [
    eventOf('split_changed', actor, at, {
      split_mode: order.split_mode ?? 'none',
      checks: inSplit,
      grouped,
    }),
  ]);
}

/** Back to one check with every dish on it. Needs no payment yet. */
export function unsplit(order: Order, actor: Actor): Order {
  requireChangeable(order, 1);
  if (order.split_mode === 'none' && order.checks.length === 1) return order;
  const checks = checksOf(order, 1, actor, false);
  const home = checks[0]?.id ?? '';
  return resplit(order, 'none', checks, () => home, actor);
}
