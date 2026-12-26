import type { Order } from '@tamal/api-client';
import { useEffect, useMemo, useState } from 'react';
import type { LocalDb } from '../db/types';
import { isCanonicalId } from './copyOf';
import { MAX_JOIN_DEPTH } from './lineOrigins';
import { readOrder } from './queries';
import { localDb, useSyncState } from './store';

/** The bills `order`'s joins name (`merged_in` `from_order_id`), in lower case. */
export function joinedBillIds(order: Order): string[] {
  const ids = new Set<string>();
  for (const event of order.events ?? []) {
    const from: unknown = event.kind === 'merged_in' ? event.data?.from_order_id : undefined;
    if (isCanonicalId(from)) ids.add(from.toLowerCase());
  }
  return [...ids].sort();
}

/**
 * #1621: the bills joined into `order`, and the bills joined into those (a chained join), as far
 * as `lineOrigins` follows them: what it reads to say which table each dish came from. A bill
 * this tablet does not hold, or one of another location (a join never crosses locations), is
 * left out: its dishes read as "another table". Each id is read at most once.
 */
export async function readJoinedBills(db: LocalDb, order: Order): Promise<Map<string, Order>> {
  const bills = new Map<string, Order>();
  const tried = new Set<string>([order.id.toLowerCase()]);
  let next = joinedBillIds(order);
  for (let depth = 0; depth < MAX_JOIN_DEPTH && next.length > 0; depth += 1) {
    const found: string[] = [];
    for (const id of next) {
      if (tried.has(id)) continue;
      tried.add(id);
      const bill = await readOrder(db, id);
      if (bill?.location_id !== order.location_id) continue;
      bills.set(id, bill);
      found.push(...joinedBillIds(bill));
    }
    next = found;
  }
  return bills;
}

const NONE: ReadonlyMap<string, Order> = new Map();

/** The joined bills of `order` (`readJoinedBills`), read again when a sync brings data. */
export function useJoinedBills(order: Order | null): ReadonlyMap<string, Order> {
  const { changes } = useSyncState();
  const named = useMemo(() => (order === null ? '' : joinedBillIds(order).join(',')), [order]);
  const [state, setState] = useState<{ key: string; bills: ReadonlyMap<string, Order> }>({
    key: '',
    bills: NONE,
  });
  useEffect(() => {
    if (order === null || named === '') return undefined;
    let stopped = false;
    void localDb()
      .then((db) => readJoinedBills(db, order))
      .then(
        (bills) => {
          if (!stopped) setState({ key: named, bills });
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [order, named, changes]);
  return named !== '' && state.key === named ? state.bills : NONE;
}
