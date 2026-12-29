import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Authority } from '../../../pin/authority';
import { id, item, LOCATION_ID, VOID_MANAGER } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { splitByItem } from '../../../local/splitDocs';
import { RefundSheet } from './RefundSheet';
import { dishWhere, otherCheckQuestion, paymentWhere, preselectedPayment } from './refundChecks';

// the payout lookup reads the tablet's database, which a static render has none of
vi.mock('./useTipPaidOut', () => ({ useTipPaidOut: () => null }));

/**
 * #2019 (waiter loop r104, proposed, recommended default): a table of 4 seats split into two
 * family checks before paying: seats 1 and 2 on Cuenta 1 (two Coca-Colas, card $60.00), seats 3
 * and 4 on Cuenta 2 (a Coca-Cola and a water, card $70.00). Refunding the Coca-Cola of seat 3
 * names its seat and check, preselects Cuenta 2's card, and asks before Cuenta 1's.
 */
const T = Date.parse('2026-12-29T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const COCA = item(220, 'Coca-Cola', 3000, { kind: 'drink' });
const WATER = item(221, 'Agua mineral', 4000, { kind: 'drink' });
const chip = (p: { method: string; amount: number }) =>
  `${p.method === 'card' ? 'Tarjeta' : 'Efectivo'} $${(p.amount / 100).toFixed(2)}`;

function family(secondPays: 'card' | 'cardAndCash' = 'card'): Order {
  let order = openOrder(
    {
      location: { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' },
      folio: 'D-0001',
      table: { id: id(404), label: '1' },
    },
    ana(),
  );
  const dishes = [COCA, COCA, COCA, WATER];
  for (const [index, dish] of dishes.entries()) {
    order = addLine(order, { item: dish, seat: index + 1 }, ana(index + 1));
  }
  const placement = new Map((order.lines ?? []).map((l) => [l.id, (l.seat ?? 1) <= 2 ? 1 : 2]));
  order = computeOrder(splitByItem(order, 2, placement, ana(10)));
  const [one, two] = [...order.checks].sort((a, b) => a.seq - b.seq);
  if (one === undefined || two === undefined) throw new Error('two checks expected');
  order = addPayment(
    order,
    { checkId: one.id, method: 'card', amount: one.totals.total, tip: 0, reference: '1111' },
    ana(11),
    id(700),
  );
  if (secondPays === 'card') {
    order = addPayment(
      order,
      { checkId: two.id, method: 'card', amount: two.totals.total, tip: 0, reference: '2222' },
      ana(12),
      id(700),
    );
  } else {
    order = addPayment(
      order,
      { checkId: two.id, method: 'card', amount: 4000, tip: 0, reference: '2222' },
      ana(12),
      id(700),
    );
    order = addPayment(
      order,
      { checkId: two.id, method: 'cash', amount: two.totals.total - 4000, tip: 0, tendered: 3000 },
      ana(13),
      id(700),
    );
  }
  return computeOrder({ ...order, status: 'closed' });
}

const lineOfSeat = (order: Order, seat: number) => {
  const line = (order.lines ?? []).find((l) => l.seat === seat);
  if (line === undefined) throw new Error(`no dish on seat ${String(seat)}`);
  return line;
};
const paymentOf = (order: Order, seq: number) => {
  const check = order.checks.find((c) => c.seq === seq);
  const payment = (order.payments ?? []).find((p) => p.check_id === check?.id);
  if (payment === undefined) throw new Error(`no payment on check ${String(seq)}`);
  return payment;
};

describe('which check a refunded dish and payment are on (#2019)', () => {
  it('names the seat and the check of each dish, and the check of each payment', () => {
    const order = family();
    expect(dishWhere(order, lineOfSeat(order, 3))).toBe('Asiento 3 · Cuenta 2');
    expect(dishWhere(order, lineOfSeat(order, 1))).toBe('Asiento 1 · Cuenta 1');
    expect(paymentWhere(order, paymentOf(order, 2))).toBe('Cuenta 2');
  });

  it("preselects the payment of the dish's own check, never the last card", () => {
    const order = family();
    const payments = order.payments ?? [];
    expect(preselectedPayment(order, payments, [])).toBeNull();
    expect(preselectedPayment(order, payments, [lineOfSeat(order, 1).id])?.id).toBe(
      paymentOf(order, 1).id,
    );
    expect(preselectedPayment(order, payments, [lineOfSeat(order, 3).id])?.id).toBe(
      paymentOf(order, 2).id,
    );
  });

  it('preselects none when the check was paid in two payments, or the dishes span two checks', () => {
    const order = family('cardAndCash');
    const payments = order.payments ?? [];
    expect(preselectedPayment(order, payments, [lineOfSeat(order, 3).id])).toBeNull();
    const both = family();
    const ids = [lineOfSeat(both, 1).id, lineOfSeat(both, 3).id];
    expect(preselectedPayment(both, both.payments ?? [], ids)).toBeNull();
  });

  it("asks before giving back on another check's payment, and not on its own", () => {
    const order = family();
    const payments = order.payments ?? [];
    const dish = [lineOfSeat(order, 3).id];
    expect(otherCheckQuestion(order, payments, paymentOf(order, 2), dish, chip)).toBeNull();
    expect(otherCheckQuestion(order, payments, paymentOf(order, 1), dish, chip)?.text).toBe(
      'Este platillo se cobró en la Cuenta 2 (Tarjeta $70.00). ¿Devolver en Tarjeta $60.00 de la Cuenta 1?',
    );
  });

  it('asks when any chosen dish is on another check, and an answer holds only for what it saw', () => {
    const order = family();
    const payments = order.payments ?? [];
    const one = paymentOf(order, 1);
    const seat3 = otherCheckQuestion(order, payments, one, [lineOfSeat(order, 3).id], chip);
    const both = otherCheckQuestion(
      order,
      payments,
      one,
      [lineOfSeat(order, 1).id, lineOfSeat(order, 3).id],
      chip,
    );
    expect(both?.text).toBe(
      'Estos platillos se cobraron en la Cuenta 1 y en la Cuenta 2. ¿Devolver en Tarjeta $60.00 de la Cuenta 1?',
    );
    expect(both?.key).not.toBe(seat3?.key);
    const seat4 = otherCheckQuestion(order, payments, one, [lineOfSeat(order, 4).id], chip);
    expect(seat4?.key).toBe(seat3?.key);
  });

  it("asks even when the only payment left is another check's", () => {
    const order = family();
    const left = [paymentOf(order, 1)];
    const dish = [lineOfSeat(order, 3).id];
    expect(preselectedPayment(order, left, dish)?.id).toBe(paymentOf(order, 1).id);
    expect(otherCheckQuestion(order, left, paymentOf(order, 1), dish, chip)?.text).toBe(
      'Este platillo se cobró en la Cuenta 2. ¿Devolver en Tarjeta $60.00 de la Cuenta 1?',
    );
  });

  it('an equal split counts every check, one the split dropped included, as the money rules do', () => {
    const order = family();
    const equal: Order = {
      ...order,
      split_mode: 'equal',
      checks: order.checks.map((c) => (c.seq === 2 ? { ...c, in_split: false } : c)),
    };
    const dish = [lineOfSeat(equal, 3).id];
    const payments = equal.payments ?? [];
    expect(otherCheckQuestion(equal, payments, paymentOf(equal, 2), dish, chip)).toBeNull();
    expect(dishWhere(equal, lineOfSeat(equal, 3))).toBe('Asiento 3');
  });
});

const authority = {
  managers: [VOID_MANAGER],
  reopeners: [],
  priceApprovers: [],
  cashApprovers: [],
  waitOf: () => Promise.resolve(0),
  ask: () => Promise.reject(new Error('not used')),
  waitOfAny: () => Promise.resolve(0),
  askAny: () => Promise.reject(new Error('not used')),
} as unknown as Authority;

describe('the refund sheet of a bill split into family checks (#2019)', () => {
  const markup = renderToStaticMarkup(
    <RefundSheet
      order={family()}
      authority={authority}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

  it('shows the seat and check under each dish and the check under each payment', () => {
    expect(markup).toContain('<small>Asiento 3 · Cuenta 2</small>');
    expect(markup).toMatch(/Tarjeta \$70\.00<small>Cuenta 2<\/small>/);
  });

  it('preselects no payment before a dish is chosen', () => {
    expect(markup).not.toMatch(/role="radio" aria-checked="true"[^>]*>Tarjeta/);
  });
});
