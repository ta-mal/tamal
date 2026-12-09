/**
 * Small builders of orders for the tests, the same as `packages/api-contracts/tests/
 * build_vectors.py`: `order([line(1, 2800, '2')])` is one order with one check and one line.
 * The amounts start at zero; `computeOrder` fills them in.
 */
import {
  centavos,
  type Check,
  decimal,
  type Discount,
  type LineAmounts,
  type LineModifier,
  type Order,
  type OrderLine,
  type Payment,
  type PaymentMethod,
  type SplitMode,
  type Totals,
} from '@tamal/api-client';

export const T0 = '2026-12-01T14:00:00-06:00';

/** A different id for each kind of thing and each number: `id(2, 7)` is line 7. */
export function id(kind: number, n: number): string {
  return `00000000-0000-7000-8000-${String(kind * 10_000_000 + n).padStart(12, '0')}`;
}

export const STAFF = id(7, 1);
const DEVICE = id(7, 2);
const LOCATION = id(7, 3);
const SHIFT = id(7, 4);

const zero = centavos(0);

export function noTotals(): Totals {
  return {
    gross: zero,
    subtotal: zero,
    discount: zero,
    tax: zero,
    total: zero,
    tip: zero,
    paid: zero,
    due: zero,
  };
}

export function noAmounts(): LineAmounts {
  return { gross: zero, discount: zero, net: zero, tax: zero };
}

export function check(n: number, part?: [part: number, parts: number]): Check {
  return {
    id: id(1, n),
    seq: n,
    status: 'open',
    totals: noTotals(),
    ...(part ? { equal_part: { part: part[0], parts: part[1] } } : {}),
  };
}

export function modifier(n: number, priceDelta: number, qty?: number): LineModifier {
  return {
    group_id: id(4, n),
    option_id: id(5, n),
    name: `Mod ${n}`,
    price_delta: centavos(priceDelta),
    ...(qty === undefined ? {} : { qty }),
  };
}

export interface LineOptions {
  check?: number;
  rate?: string;
  mods?: number[];
  discount?: Discount;
  void?: boolean;
}

export function line(n: number, price: number, qty = '1', options: LineOptions = {}): OrderLine {
  return {
    id: id(2, n),
    menu_item_id: id(3, n),
    name: `Item ${n}`,
    qty: decimal(qty),
    unit_price: centavos(price),
    tax_rate: decimal(options.rate ?? '0.16'),
    check_id: id(1, options.check ?? 1),
    created_at: T0,
    created_by: STAFF,
    device_id: DEVICE,
    modifiers: (options.mods ?? []).map((delta, i) => modifier(i, delta)),
    ...(options.discount ? { discount: options.discount } : {}),
    ...(options.void
      ? { void: { at: T0, by: STAFF, reason_code: 'wrong_item', was_prepared: false } }
      : {}),
    amounts: noAmounts(),
  };
}

export function percentOff(percent: string): Discount {
  return { kind: 'percent', percent: decimal(percent), reason_code: 'promo', at: T0, by: STAFF };
}

export function amountOff(amount: number): Discount {
  return { kind: 'amount', amount: centavos(amount), reason_code: 'promo', at: T0, by: STAFF };
}

export function courtesy(): Discount {
  return { kind: 'courtesy', reason_code: 'promo', at: T0, by: STAFF };
}

export interface PayOptions {
  tip?: number;
  /** Cash handed over. The change is worked out from it. */
  tendered?: number;
  reversed?: boolean;
}

export function pay(
  n: number,
  checkN: number,
  method: PaymentMethod,
  amount: number,
  options: PayOptions = {},
): Payment {
  const tip = options.tip ?? 0;
  return {
    id: id(6, n),
    check_id: id(1, checkN),
    shift_id: SHIFT,
    method,
    amount: centavos(amount),
    tip: centavos(tip),
    ...(options.tendered === undefined
      ? {}
      : {
          tendered: centavos(options.tendered),
          change: centavos(options.tendered - amount - tip),
        }),
    created_at: T0,
    created_by: STAFF,
    device_id: DEVICE,
    ...(options.reversed ? { reversal: { at: T0, by: STAFF, reason_code: 'wrong_method' } } : {}),
  };
}

export interface OrderOptions {
  checks?: Check[];
  split?: SplitMode;
  discount?: Discount;
  payments?: Payment[];
}

export function order(lines: OrderLine[], options: OrderOptions = {}): Order {
  return {
    id: id(9, 1),
    location_id: LOCATION,
    business_date: '2026-12-01',
    folio: 'A-0001',
    channel: 'dine_in',
    status: 'open',
    split_mode: options.split ?? 'none',
    opened_at: T0,
    opened_by: STAFF,
    assigned_to: STAFF,
    device_id: DEVICE,
    updated_at: T0,
    checks: options.checks ?? [check(1)],
    lines,
    ...(options.discount ? { discount: options.discount } : {}),
    payments: options.payments ?? [],
    totals: noTotals(),
  };
}
