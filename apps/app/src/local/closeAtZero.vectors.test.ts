import { readFileSync } from 'node:fs';
import type { Discount, Order, OrderLine, Payment } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { canCloseAtZero } from './closeAtZero';
import { id, LOCATION_ID } from './fixtures.testing';

/**
 * #1854 "cerrar-en-cero" (waiter loop r58), read as on the server: both suites read the same
 * cases (`packages/api-contracts/vectors/close_at_zero.json`, `test_close_at_zero_1854.py`). The
 * tablet offers "Cerrar cuenta · $0.00" on an open bill with a dish that counts, a total of
 * $0.00, nothing due and no payment standing; an empty bill keeps "Cancelar cuenta".
 */
interface LineSpec {
  price: number;
  qty: string;
  discount: string | null;
  void: boolean;
}
interface Case {
  name: string;
  lines: LineSpec[];
  order_discount: string | null;
  payments: { amount: number; reversed: boolean }[];
  status: 'open' | 'closed';
  expect: { total: number; due: number; closes_at_zero: boolean };
}
const V = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/close_at_zero.json', import.meta.url),
    'utf-8',
  ),
) as { cases: Case[] };

const AT = '2026-12-01T20:00:01Z';
const CHECK = id(1);

function discountOf(spec: string | null): Discount | null {
  if (spec === null) return null;
  const base = { reason_code: 'staff_meal', at: AT, by: id(13) };
  if (spec === 'courtesy') return { ...base, kind: 'courtesy' };
  const [kind, value] = spec.split(':');
  return (
    kind === 'percent'
      ? { ...base, kind: 'percent', percent: value }
      : { ...base, kind: 'amount', amount: Number(value) }
  ) as Discount;
}

function billOf(c: Case): Order {
  const lines = c.lines.map(
    (spec, n) =>
      ({
        id: id(2000 + n),
        menu_item_id: id(100),
        name: 'Gringa de pastor',
        qty: spec.qty,
        price: spec.price,
        tax_rate: '0.16',
        check_id: CHECK,
        created_at: AT,
        created_by: id(11),
        device_id: id(20),
        sent_at: AT,
        discount: discountOf(spec.discount),
        void: spec.void
          ? { at: AT, by: id(13), reason_code: 'wrong_item', was_prepared: false }
          : null,
        amounts: { gross: 0, discount: 0, net: 0, tax: 0 },
      }) as unknown as OrderLine,
  );
  const payments = c.payments.map(
    (spec, n) =>
      ({
        id: id(6000 + n),
        check_id: CHECK,
        shift_id: id(3),
        method: 'card',
        amount: spec.amount,
        tip: 0,
        created_at: AT,
        created_by: id(12),
        device_id: id(20),
        reversal: spec.reversed ? { at: AT, by: id(13), reason_code: 'wrong_method' } : null,
      }) as unknown as Payment,
  );
  const zero = { gross: 0, subtotal: 0, discount: 0, tax: 0, total: 0, tip: 0, paid: 0, due: 0 };
  return computeOrder({
    id: id(9),
    location_id: LOCATION_ID,
    business_date: '2026-12-01',
    folio: 'A-0001',
    channel: 'dine_in',
    status: c.status,
    opened_at: AT,
    opened_by: id(11),
    assigned_to: id(11),
    device_id: id(20),
    closed_at: c.status === 'closed' ? AT : null,
    discount: discountOf(c.order_discount),
    lines,
    checks: [{ id: CHECK, seq: 1, status: 'open', totals: zero, in_split: true }],
    payments,
    events: [],
    totals: zero,
    updated_at: AT,
  } as unknown as Order);
}

describe('close_at_zero.json: when the tablet offers "Cerrar cuenta · $0.00" (#1854)', () => {
  for (const c of V.cases) {
    it(c.name, () => {
      const bill = billOf(c);
      expect(bill.totals.total).toBe(c.expect.total);
      expect(bill.totals.due).toBe(c.expect.due);
      expect(canCloseAtZero(bill)).toBe(c.expect.closes_at_zero);
    });
  }
});
