import { centavos, type Order, type OrderLine } from '@tamal/api-client';
import { id, LOCATION_ID, T0 } from '../../../local/fixtures.testing';

/** For tests only: open orders as the server sends them, with the parts the floor reads. */

export const MINUTE = 60_000;
export const T0_MS = Date.parse(T0);
export const ANA_ID = id(300);
export const BETO_ID = id(301);

export function lineOf(n: number, name: string, price: number, extra: Partial<OrderLine> = {}) {
  return {
    id: id(900 + n),
    name,
    qty: '1',
    price: centavos(price),
    created_at: T0,
    amounts: { gross: price, net: price, discount: 0, tax: 0 },
    ...extra,
  } as unknown as OrderLine;
}

export interface OrderOptions {
  table?: { id: string; label: string } | null;
  by?: string;
  minutes?: number;
  channel?: Order['channel'];
  lines?: OrderLine[];
  paid?: number;
  guests?: number | null;
  billAtMinute?: number | null;
}

/** One open order. `total` is the sum of its lines, as the server would compute it. */
export function openOrderOf(n: number, options: OrderOptions = {}): Order {
  const { table = null, by = ANA_ID, minutes = 0, channel = 'dine_in', lines = [] } = options;
  const total = lines.reduce((sum, line) => sum + line.price, 0);
  const paid = options.paid ?? 0;
  const billAt = options.billAtMinute;
  return {
    id: id(500 + n),
    location_id: LOCATION_ID,
    status: 'open',
    folio: `A-${String(n).padStart(4, '0')}`,
    channel,
    table_id: table?.id ?? null,
    table_label: table?.label ?? null,
    assigned_to: by,
    opened_by: by,
    opened_at: new Date(T0_MS + minutes * MINUTE).toISOString(),
    guests: options.guests ?? null,
    lines,
    checks: [],
    events:
      billAt == null
        ? []
        : [{ kind: 'precheck_printed', at: new Date(T0_MS + billAt * MINUTE).toISOString() }],
    totals: {
      total: centavos(total),
      paid: centavos(paid),
      due: centavos(total - paid),
      discount: 0,
      gross: total,
      subtotal: total,
      tax: 0,
      tip: 0,
    },
  } as unknown as Order;
}
