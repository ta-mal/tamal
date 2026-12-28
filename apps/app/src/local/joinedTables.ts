import type { Order, Table } from '@tamal/api-client';
import { isCanonicalId } from './copyOf';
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

/** The tables named by the `from_table_ids` of the order's `merged_in` events, other than its own. */
export function absorbedTableIds(order: Order): string[] {
  const own = idOf(order.table_id);
  const found = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'merged_in') continue;
    const list: unknown = event.data?.from_table_ids;
    for (const entry of Array.isArray(list) ? (list as unknown[]) : []) {
      const table = idOf(entry);
      if (table !== null && table !== own) found.add(table);
    }
  }
  return [...found];
}

/** The bills a `merged_in` event names that carry no table ids (a join made before TM-1830). */
function legacySources(order: Order): string[] {
  const out: string[] = [];
  for (const event of order.events ?? []) {
    if (event.kind !== 'merged_in' || Array.isArray(event.data?.from_table_ids)) continue;
    const from = idOf(event.data?.from_order_id);
    if (from !== null) out.push(from);
  }
  return out;
}

export interface JoinedInto {
  /** The open bill that took the table in. */
  order: Order;
  /** The table that bill is on. */
  table: Table;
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
    const named = new Set(absorbedTableIds(host));
    let queue = legacySources(host);
    const tried = new Set<string>();
    for (let depth = 0; depth < MAX_JOIN_DEPTH && queue.length > 0; depth += 1) {
      const next: string[] = [];
      for (const orderId of queue) {
        if (tried.has(orderId)) continue;
        tried.add(orderId);
        const bill = await read(orderId);
        if (bill?.location_id !== host.location_id) continue;
        const own = idOf(bill.table_id);
        if (own !== null) named.add(own);
        for (const table of absorbedTableIds(bill)) named.add(table);
        next.push(...legacySources(bill));
      }
      queue = next;
    }
    // TODO: #1834 a table is released when its own check is paid, not only when the bill closes
    named.delete(hostTable.id.toLowerCase());
    const taken = [...named]
      .map((id) => byId.get(id))
      .filter((table): table is Table => table !== undefined);
    if (taken.length === 0) continue;
    holds.set(hostTable.id, [...(holds.get(hostTable.id) ?? []), ...taken]);
    for (const table of taken) {
      // The oldest bill keeps the table when two claim it (any tablet reads the same).
      const kept = into.get(table.id);
      if (kept === undefined || host.opened_at < kept.order.opened_at) {
        into.set(table.id, { order: host, table: hostTable });
      }
    }
  }
  return { into, holds };
}
