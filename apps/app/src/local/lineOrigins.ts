import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { instantUs, isCanonicalId } from './copyOf';

/**
 * #1621 (proposed, recommended default, waiter loop r14): which table each dish of a joined bill
 * came from, read from the facts a join already stores (contract 5.3 rule 17), so nothing new is
 * written or synced and an old join reads the same:
 *
 * - a copy a join added is named in its `merged_in` event's `copy_of` (`{copy, dish, ...}`), and
 *   the event names the bill it came from (`from_order_id`). The dish comes from the table of the
 *   bill it was first rung on: when that bill holds the dish as a copy too (a chained join), the
 *   rule follows it on, bill by bill. A bill this device does not hold reads as "another table".
 * - a dish rung on the bill itself before the first join of another table comes from the table
 *   the bill was on at that join (its `table_changed` events say which).
 * - a dish rung on the bill after that join is shared by the joined tables.
 * - a changed dish (`replaces_line_id`) keeps the origin of the dish it changed.
 *
 * A fold of two bills of one table (#1259) joins no other table: its copies come from the bill's
 * own table, and a bill only folded shows no origins; nor does a join whose bill this device does
 * not hold (it could be a fold). The server's twin is
 * `tamal_pos_core.line_origins`; both read the vectors in
 * `packages/pos-core/tests/vectors/line_origins.json`.
 */

/** A table a dish came from. `table` null: a bill this device does not hold ("Otra mesa"). */
export interface Origin {
  table: string | null;
  label: string | null;
}

export type LineOrigin = Origin | 'shared';

export interface Origins {
  /** The instant (µs) of the first join of another table; null when the bill joined none. */
  joinedAt: number | null;
  /** Each line's origin, by line id (every line of the bill, counting or not). */
  byLine: ReadonlyMap<string, LineOrigin>;
  /** The tables the bill's dishes came from: its own first, then each by its first join. */
  tables: readonly Origin[];
}

/** How many bills a chain of joins is followed through, at most. */
export const MAX_JOIN_DEPTH = 20;

const UNKNOWN: Origin = { table: null, label: null };

/** The key that tells two origins apart: the table's id, or one key for every unknown bill. */
export const originKey = (origin: Origin): string => origin.table ?? '?';

const idOf = (value: unknown): string | null => (isCanonicalId(value) ? value.toLowerCase() : null);
const textOf = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

/** Events oldest first, ties by the event's id in lower case (the server's `str(UUID)`). */
function inTime(
  a: { at: number; event: OrderEvent },
  b: { at: number; event: OrderEvent },
): number {
  const x = a.event.id.toLowerCase();
  const y = b.event.id.toLowerCase();
  return a.at - b.at || (x < y ? -1 : x > y ? 1 : 0);
}

interface Mark {
  at: number;
  from: string;
  /** dish id by copy id */
  copies: Map<string, string>;
  legacy: boolean;
}

/** The bill's join marks with a readable source, oldest first (ties by the event's id). */
function marksOf(bill: Order): Mark[] {
  return (bill.events ?? [])
    .filter((event) => event.kind === 'merged_in')
    .map((event) => ({ event, at: instantUs(event.at), from: idOf(event.data?.from_order_id) }))
    .filter(
      (each): each is { event: OrderEvent; at: number; from: string } =>
        each.from !== null && Number.isFinite(each.at),
    )
    .sort(inTime)
    .map(({ event, at, from }) => {
      const copies = new Map<string, string>();
      const list: unknown = event.data?.copy_of;
      for (const entry of Array.isArray(list) ? (list as unknown[]) : []) {
        if (typeof entry !== 'object' || entry === null) continue;
        const { copy, dish } = entry as Record<string, unknown>;
        const copyId = idOf(copy);
        const dishId = idOf(dish);
        if (copyId !== null && dishId !== null && !copies.has(copyId)) copies.set(copyId, dishId);
      }
      return { at, from, copies, legacy: !Array.isArray(list) };
    });
}

interface Move {
  event: OrderEvent;
  at: number;
}

/** A bill's `table_changed` events, oldest first (ties by the event's id). */
function movesOf(bill: Order): Move[] {
  return (bill.events ?? [])
    .filter((event) => event.kind === 'table_changed' && Number.isFinite(instantUs(event.at)))
    .map((event) => ({ event, at: instantUs(event.at) }))
    .sort(inTime);
}

/**
 * The table a bill was on at instant `at` (µs; null: now), from its `table_changed` events
 * (`moves`, from `movesOf`, when the caller already sorted them).
 */
function tableAt(bill: Order, at: number | null, moves: Move[] | null = null): Origin {
  const side = (event: OrderEvent, prefix: 'from' | 'to'): Origin => {
    const table = idOf(event.data?.[`${prefix}_table_id`]);
    return table === null
      ? UNKNOWN
      : { table, label: textOf(event.data?.[`${prefix}_table_label`]) };
  };
  if (at !== null) {
    const sorted = moves ?? movesOf(bill);
    const before = sorted.filter((move) => move.at <= at).at(-1);
    if (before !== undefined) return side(before.event, 'to');
    const [first] = sorted;
    if (first !== undefined) return side(first.event, 'from');
  }
  const table = idOf(bill.table_id);
  return table === null ? UNKNOWN : { table, label: textOf(bill.table_label) };
}

/**
 * #1693 (#1643's first half): the table `bill` was on at instant `at` (ISO), from its
 * `table_changed` events (a seated bar tab's has no `from_*` table, its "Deshacer" no `to_*`);
 * null: no table then. With no move, the table it has. The server's `line_origins.table_when`.
 */
export function tableWhen(bill: Order, at: string): string | null {
  const us = instantUs(at);
  return tableAt(bill, Number.isFinite(us) ? us : null).table;
}

/** The bill each dish copied into `bill` came from: its oldest join that carries it. */
function sourcesOf(bill: Order): Map<string, string> {
  const found = new Map<string, string>();
  for (const mark of marksOf(bill)) {
    for (const dish of mark.copies.values()) if (!found.has(dish)) found.set(dish, mark.from);
  }
  return found;
}

/** Where `dish` was first rung, following it through the bills it was copied from. */
function dishOrigin(
  bills: ReadonlyMap<string, Order>,
  billId: string,
  dish: string,
  depth: number,
  sources: Map<string, Map<string, string>>,
): Origin {
  const bill = bills.get(billId);
  if (bill === undefined) return UNKNOWN;
  if (depth < MAX_JOIN_DEPTH) {
    // Each bill's joins are read once per call (`sources`), however many dishes it carries.
    let known = sources.get(billId);
    if (known === undefined) {
      known = sourcesOf(bill);
      sources.set(billId, known);
    }
    const from = known.get(dish);
    if (from !== undefined) return dishOrigin(bills, from, dish, depth + 1, sources);
  }
  // The bill is gone with its join: the table it had then is the one it has now.
  // TODO: #1630 read the source's own origins at its join (its shared dishes, a move before).
  return tableAt(bill, null);
}

/** The first line of a dish's changes: the line `line` replaces, and so on. */
function rootOf(line: OrderLine, byId: ReadonlyMap<string, OrderLine>): OrderLine {
  const seen = new Set<string>();
  let at = line;
  for (;;) {
    seen.add(at.id.toLowerCase());
    const before =
      at.replaces_line_id == null ? undefined : byId.get(at.replaces_line_id.toLowerCase());
    if (before === undefined || seen.has(before.id.toLowerCase())) return at;
    at = before;
  }
}

/**
 * The origins of `order`'s dishes. `bills` holds the other bills this device has (by id), from
 * which the joined bills are read; the order itself need not be in it.
 */
export function lineOrigins(order: Order, bills: ReadonlyMap<string, Order>): Origins {
  const lines = order.lines ?? [];
  // Lines by canonical id (lower case), as `copy_of` names them.
  const byId = new Map(lines.map((line) => [line.id.toLowerCase(), line]));
  const marks = marksOf(order);
  const copied = new Map<string, Origin>();
  // Copies from the bill's own table at their join (a fold, #1259): the bill's own dishes,
  // whatever table it moved to since, and even when the fold came after the join (an offline
  // tablet's bill of the table, rung before it); they read as its home table. A fold of what
  // the joined party asked for after a move to another table reads home too (#1630).
  const folded = new Set<string>();
  // Where each copy came from, and which marks joined another table.
  let joinedAt: number | null = null;
  const sources = new Map<string, Map<string, string>>();
  const moves = movesOf(order);
  for (const mark of marks) {
    const own = tableAt(order, mark.at, moves);
    const found: Origin[] = [];
    const take = (copy: string, origin: Origin) => {
      copied.set(copy, origin);
      found.push(origin);
      if (origin.table !== null && originKey(origin) === originKey(own)) folded.add(copy);
    };
    for (const [copy, dish] of mark.copies) {
      if (!byId.has(copy) || copied.has(copy)) continue;
      take(copy, dishOrigin(bills, mark.from, dish, 1, sources));
    }
    if (mark.legacy) {
      // A join from before `copy_of` (#1440): its copies are the lines born at its instant.
      const source = bills.get(mark.from);
      const origin = source === undefined ? UNKNOWN : tableAt(source, null);
      for (const [id, line] of byId) {
        if (!copied.has(id) && instantUs(line.created_at) === mark.at) take(id, origin);
      }
    }
    // A bill this device does not hold proves no other table: it may be a fold of this one.
    if (
      joinedAt === null &&
      found.some((origin) => origin.table !== null && originKey(origin) !== originKey(own))
    ) {
      joinedAt = mark.at;
    }
  }
  const home = tableAt(order, joinedAt, moves);
  const byLine = new Map<string, LineOrigin>();
  for (const line of lines) {
    const root = rootOf(line, byId);
    const rootId = root.id.toLowerCase();
    const origin = folded.has(rootId)
      ? home
      : (copied.get(rootId) ??
        (joinedAt !== null && instantUs(root.created_at) >= joinedAt ? 'shared' : home));
    byLine.set(line.id, origin);
  }
  const tables: Origin[] = [home];
  for (const [copy, origin] of copied) {
    if (folded.has(copy)) continue;
    if (!tables.some((known) => originKey(known) === originKey(origin))) tables.push(origin);
  }
  return { joinedAt, byLine, tables: joinedAt === null ? [home] : tables };
}

/** The most checks a split makes (`splitDocs.ts` `MAX_CHECKS`, server `MAX_CHECKS`). */
const MAX_SPLIT_CHECKS = 20;

export interface OriginSplit {
  count: number;
  /** The check number (1..count) of every dish that counts; a shared dish's home is check 1. */
  placement: Record<string, number>;
  /** The dishes added after the join, in the bill's order: every check shares them. */
  shared: string[];
  /** The table of each check, by number. */
  names: Origin[];
  /**
   * #1625: every check number (1..count) for each dish in `shared`, saved as its
   * `share_check_ids`, so the checks pay it in equal parts (money rule 9).
   */
  shares: Record<string, number[]>;
}

/**
 * #1621 "Por mesa de origen": one check per table whose dishes still count, in the order of
 * `Origins.tables` (the bill's own table first), each dish on its table's check and the dishes
 * added after the join (`shared`) shared by every check in equal parts (#1625, #1618's shared
 * dish: the first check by number takes the leftover centavos), their own check the first. Null
 * when the bill joined no other table, or fewer than two tables (or more than 20) still have a
 * dish. Server: `line_origins.origin_split`.
 */
export function originSplit(
  order: Order,
  bills: ReadonlyMap<string, Order>,
  found: Origins = lineOrigins(order, bills),
): OriginSplit | null {
  if (found.joinedAt === null) return null;
  const live = (order.lines ?? []).filter((line) => counts(line));
  const keys = new Set<string>();
  for (const line of live) {
    const origin = found.byLine.get(line.id);
    if (origin !== undefined && origin !== 'shared') keys.add(originKey(origin));
  }
  const names = found.tables.filter((table) => keys.has(originKey(table)));
  if (names.length < 2 || names.length > MAX_SPLIT_CHECKS) return null;
  const placement: Record<string, number> = {};
  const shared: string[] = [];
  for (const line of live) {
    const origin = found.byLine.get(line.id) ?? 'shared';
    if (origin === 'shared') {
      placement[line.id] = 1;
      shared.push(line.id);
    } else {
      placement[line.id] = names.findIndex((name) => originKey(name) === originKey(origin)) + 1;
    }
  }
  const every = names.map((_, index) => index + 1);
  const shares = Object.fromEntries(shared.map((id) => [id, [...every]]));
  return { count: names.length, placement, shared, names, shares };
}
