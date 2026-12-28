import type { Order, OrderEvent, Table } from '@tamal/api-client';
import { instantUs, isCanonicalId } from './copyOf';
import { MAX_JOIN_DEPTH } from './lineOrigins';

/**
 * TM-1830 (proposed, recommended default, waiter loop r52): the floor keeps a table whose bill was
 * joined into another table's as occupied ("Unida a Mesa 5"), and the table that took it in reads
 * "Mesa 5 + 6". Nothing new is stored as a fact of its own: it is read from the join's
 * `merged_in` event, whose `data.from_table_ids` names the tables the joined bill held (its own
 * table first, then those it had taken in). A join of an older tablet has none: the bill joined
 * away, when this device still holds it, says its table. Two tablets in any order read the same.
 */

const idOf = (value: unknown): string | null => (isCanonicalId(value) ? value.toLowerCase() : null);

const mergedIn = (order: Order): OrderEvent[] =>
  (order.events ?? []).filter((event) => event.kind === 'merged_in');

/** The tables named by the `from_table_ids` of the order's `merged_in` events, other than its own. */
export function absorbedTableIds(order: Order): string[] {
  return [...absorbedSince(order).keys()];
}

/**
 * Each of those tables with the instant (µs) it was joined: the event's `from_table_at_us` has
 * each table's own join (a table taken in through a chain keeps its first join's instant, as the
 * server dates it), else the event's own instant. The earliest wins.
 */
export function absorbedSince(order: Order): Map<string, number> {
  const own = idOf(order.table_id);
  const found = new Map<string, number>();
  for (const event of mergedIn(order)) {
    const list: unknown = event.data?.from_table_ids;
    const dated: unknown = event.data?.from_table_at_us;
    const at = instantUs(event.at);
    for (const entry of Array.isArray(list) ? (list as unknown[]) : []) {
      const table = idOf(entry);
      if (table === null || table === own) continue;
      const own1 =
        typeof dated === 'object' && dated !== null
          ? (dated as Record<string, unknown>)[table]
          : undefined;
      const us = typeof own1 === 'number' && Number.isFinite(own1) ? own1 : at;
      found.set(table, Math.min(found.get(table) ?? Number.POSITIVE_INFINITY, us));
    }
  }
  return found;
}

/**
 * The bills a `merged_in` event names. A join made before TM-1830 has no table ids, and a join
 * made by a newer tablet may have left out the tables an older tablet's join had brought in, so
 * every named bill this device still holds is read.
 */
function legacySources(order: Order): { id: string; at: number }[] {
  const out: { id: string; at: number }[] = [];
  for (const event of mergedIn(order)) {
    const id = idOf(event.data?.from_order_id);
    if (id !== null) out.push({ id, at: instantUs(event.at) });
  }
  return out;
}

export interface JoinedInto {
  /** The open bill that took the table in. */
  order: Order;
  /** The table that bill is on. */
  table: Table;
  /** The instant (µs) of the join that took it in (NaN: unknown). */
  since: number;
}

export interface JoinMap {
  /** Each joined table's id: the bill that holds it. */
  into: Map<string, JoinedInto>;
  /** Each host table's id: the tables its bills took in, in the order the floor lists them. */
  holds: Map<string, Table[]>;
}

/**
 * What the open bills of the floor hold. `tables` are the floor's active tables; `read` finds a
 * bill this device still has (for a join with no table ids in its event).
 */
export async function joinedTablesOf(
  orders: readonly Order[],
  tables: readonly Table[],
  read: (orderId: string) => Promise<Order | null>,
): Promise<JoinMap> {
  const byId = new Map(tables.map((table) => [table.id.toLowerCase(), table]));
  const into = new Map<string, JoinedInto>();
  const holds = new Map<string, Table[]>();
  for (const host of orders) {
    const hostTable = host.table_id == null ? undefined : byId.get(host.table_id.toLowerCase());
    if (hostTable === undefined) continue;
    const named = absorbedSince(host);
    let queue = legacySources(host);
    const tried = new Set<string>();
    for (let depth = 0; depth < MAX_JOIN_DEPTH && queue.length > 0; depth += 1) {
      const next: { id: string; at: number }[] = [];
      for (const { id, at } of queue) {
        if (tried.has(id)) continue;
        tried.add(id);
        const bill = await read(id);
        if (bill?.location_id !== host.location_id) continue;
        const own = idOf(bill.table_id);
        const reached = absorbedSince(bill);
        if (own !== null) reached.set(own, Math.min(reached.get(own) ?? at, at));
        for (const [table, us] of reached) {
          named.set(table, Math.min(named.get(table) ?? Number.POSITIVE_INFINITY, us));
        }
        next.push(...legacySources(bill));
      }
      queue = next;
    }
    // TODO: #1834 a table is released when its own check is paid, not only when the bill closes
    named.delete(hostTable.id.toLowerCase());
    const taken = [...named.keys()]
      .map((id) => byId.get(id))
      .filter((table): table is Table => table !== undefined);
    if (taken.length === 0) continue;
    holds.set(hostTable.id, [...(holds.get(hostTable.id) ?? []), ...taken]);
    for (const table of taken) {
      // The oldest bill keeps the table when two claim it (any tablet reads the same).
      const kept = into.get(table.id);
      if (kept === undefined || host.opened_at < kept.order.opened_at) {
        into.set(table.id, {
          order: host,
          table: hostTable,
          since: named.get(table.id.toLowerCase()) ?? Number.NaN,
        });
      }
    }
  }
  return { into, holds };
}

/**
 * Whether an order on a joined table is the kind the server flags: opened after the join, or up
 * to the clock tolerance before it (two tablets' clocks). An order opened well before is another
 * bill the table already had. `since` unknown: every order counts.
 */
export function openedAfterJoin(order: Order, since: number): boolean {
  if (Number.isNaN(since)) return true;
  return instantUs(order.opened_at) > since - JOIN_CLOCK_TOLERANCE_MS * 1000;
}

/** The server's clock skew tolerance (`DEFAULT_CLOCK_SKEW_TOLERANCE`, 5 minutes), in ms. */
export const JOIN_CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
