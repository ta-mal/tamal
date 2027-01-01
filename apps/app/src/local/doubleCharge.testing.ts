import type { Order, OrderLine, Payment } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { id, LOCATION_ID } from './fixtures.testing';

/** TM-2151: a one-check bill of `total` centavos and its payments, for the double-charge tests. */
export interface PaySpec {
  amount: number;
  tip: number;
  /** Seconds after the bill opened. */
  t: number;
  by: string;
  reversed: boolean;
  /** The tablet that took it (device 20 when left out). */
  device?: string;
  shift?: string;
}

export const OPENED_MS = Date.parse('2026-12-01T20:00:00Z');
export const CHECK = id(1);
export const instant = (t: number): string => new Date(OPENED_MS + t * 1000).toISOString();

export function billOf(total: number, specs: readonly PaySpec[], more: Partial<Order> = {}): Order {
  const line = {
    id: id(2000),
    menu_item_id: id(100),
    name: 'Gringa de pastor',
    qty: '1',
    price: total,
    tax_rate: '0.16',
    check_id: CHECK,
    created_at: instant(0),
    created_by: id(11),
    device_id: id(20),
    sent_at: instant(1),
    discount: null,
    void: null,
    amounts: { gross: 0, discount: 0, net: 0, tax: 0 },
  } as unknown as OrderLine;
  const payments = specs.map(
    (spec, n) =>
      ({
        id: id(6001 + n),
        check_id: CHECK,
        shift_id: spec.shift ?? id(3),
        method: 'cash',
        amount: spec.amount,
        tip: spec.tip,
        created_at: instant(spec.t),
        created_by: spec.by,
        device_id: spec.device ?? id(20),
        reversal: spec.reversed
          ? { at: instant(spec.t + 3), by: spec.by, reason_code: 'undo_charge' }
          : null,
      }) as unknown as Payment,
  );
  const zero = { gross: 0, subtotal: 0, discount: 0, tax: 0, total: 0, tip: 0, paid: 0, due: 0 };
  return computeOrder({
    id: id(9),
    location_id: LOCATION_ID,
    business_date: '2026-12-01',
    folio: 'A-0001',
    channel: 'dine_in',
    status: 'closed',
    opened_at: instant(0),
    opened_by: id(11),
    assigned_to: id(11),
    device_id: id(20),
    closed_at: instant(10),
    lines: [line],
    checks: [{ id: CHECK, seq: 1, status: 'open', totals: zero, in_split: true }],
    payments,
    events: [],
    totals: zero,
    updated_at: instant(10),
    ...more,
  } as unknown as Order);
}
