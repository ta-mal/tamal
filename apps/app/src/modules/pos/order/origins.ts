import type { Check, Order } from '@tamal/api-client';
import { counts } from '@tamal/money';
import {
  type LineOrigin,
  type Origins,
  type OriginSplit,
  originKey,
} from '../../../local/lineOrigins';
import { S } from '../../../strings';

/**
 * #1621 (proposed, recommended default, waiter loop r14): the words that say where a dish of a
 * joined bill came from (`lineOrigins`). A bill that joined no other table says nothing.
 */

const T = S.pos.ticket.origin;

// TODO: #1629 a bill with no table that received a table reads "Sin mesa" for its own dishes.
/** "De Mesa 2" or "Compartido" under a dish; null when the bill joined no other table. */
export function dishOriginText(origins: Origins | null, lineId: string): string | null {
  if (origins?.joinedAt == null) return null;
  const origin = origins.byLine.get(lineId);
  if (origin === undefined) return null;
  return origin === 'shared' ? T.shared : T.dish(origin.label);
}

/** "de Mesa 2" or "compartida" in a round's header, when every dish of it says the same. */
export function roundOriginText(
  origins: Origins | null,
  lineIds: readonly string[],
): string | null {
  if (origins?.joinedAt == null) return null;
  let common: LineOrigin | undefined;
  for (const id of lineIds) {
    const origin = origins.byLine.get(id);
    if (origin === undefined) return null;
    if (common === undefined) common = origin;
    else if (
      (common === 'shared') !== (origin === 'shared') ||
      (common !== 'shared' && origin !== 'shared' && originKey(common) !== originKey(origin))
    ) {
      return null;
    }
  }
  if (common === undefined) return null;
  return common === 'shared' ? T.sharedRound : T.round(common.label);
}

/**
 * The dishes in Dividir cuenta's order after a join: by the table they came from (the bill's own
 * first, then each joined table), the shared ones last; the bill's order inside each.
 */
export function byOriginOrder<L extends { id: string }>(
  lines: readonly L[],
  origins: Origins | null,
): L[] {
  if (origins?.joinedAt == null) return [...lines];
  const rank = (id: string): number => {
    const origin = origins.byLine.get(id);
    if (origin === undefined || origin === 'shared') return origins.tables.length;
    const at = origins.tables.findIndex((table) => originKey(table) === originKey(origin));
    return at < 0 ? origins.tables.length : at;
  };
  return lines
    .map((line, index) => ({ line, index, rank: rank(line.id) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ line }) => line);
}

/**
 * #1625: the shares (check numbers by dish) are exactly the split by table's: each dish asked for
 * after the join shared by every check, and no other dish shared.
 */
export function holdsOriginShares(
  shares: Readonly<Record<string, readonly number[]>>,
  split: OriginSplit,
): boolean {
  const lines = Object.keys(shares);
  return (
    lines.length === Object.keys(split.shares).length &&
    lines.every((line) => {
      const want = split.shares[line];
      const have = shares[line] ?? [];
      return want?.length === have.length && want.every((seq, index) => have[index] === seq);
    })
  );
}

/**
 * The split by table's preview names (#1621): the sheet keeps every table's own dish on its
 * table's check, each check with at least one. #1641: a dish the sheet shares, and one asked for
 * after the join, belong to no table, so they may sit anywhere (like `originCheckName`).
 */
export function picksByOrigin(
  split: OriginSplit,
  placement: Readonly<Record<string, number>>,
  shareRows: Readonly<Record<string, readonly number[]>>,
): boolean {
  const own = new Set<number>();
  for (const [line, seq] of Object.entries(split.placement)) {
    if (split.shares[line] !== undefined || shareRows[line] !== undefined) continue;
    if (placement[line] !== seq) return false;
    own.add(seq);
  }
  return own.size === split.count;
}

/**
 * "Mesa 1 · Mesa 2", with " · lo compartido se divide entre las mesas" when some dishes were asked
 * for after the join (#1625: every check shares them in equal parts).
 */
export function originChipNote(split: OriginSplit): string {
  const names = split.names.map((name) => S.pos.split.originName(name.label));
  return split.shared.length === 0
    ? S.pos.split.byOriginTables(names.join(' · '))
    : S.pos.split.byOriginShared(names.join(' · '));
}

/**
 * "Mesa 2" for a check of a split whose own dishes (the ones it does not share) all came from one
 * table, when every check of the split has a table of its own, none twice; else null and the
 * split keeps its numbered names (like `seatCheckName`). Read from the dishes as they stand.
 */
export function originCheckName(
  order: Order,
  origins: Origins | null,
  check: Check,
): string | null {
  if (origins?.joinedAt == null) return null;
  if (order.split_mode !== 'by_item') return null;
  const inSplit = order.checks.filter((each) => each.in_split !== false);
  if (inSplit.length < 2) return null;
  const names = new Map<string, string>();
  const taken = new Set<string>();
  for (const each of inSplit) {
    const keys = new Map<string, string | null>();
    for (const line of order.lines ?? []) {
      if (line.check_id !== each.id || !counts(line)) continue;
      // #1641: a dish some checks share sits on the first of them; it is no check's own (two or
      // more ids make a share, as in `currentShares`).
      if ((line.share_check_ids ?? []).length > 1) continue;
      const origin = origins.byLine.get(line.id);
      if (origin === undefined || origin === 'shared') continue;
      keys.set(originKey(origin), origin.label);
    }
    const [entry] = [...keys];
    if (keys.size !== 1 || entry === undefined || taken.has(entry[0])) return null;
    taken.add(entry[0]);
    names.set(each.id, S.pos.split.originName(entry[1]));
  }
  return names.get(check.id) ?? null;
}
