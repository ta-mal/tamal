import type { Order } from '@tamal/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { activeQrCheckout, isOverpaid, newQrPayments, qrPayments } from './qrPay';
import { noteServerTime, resetServerClock } from './serverClock';

afterEach(resetServerClock);

const CHECK = '00000000-0000-4000-8000-0000000000c1';
const OTHER_CHECK = '00000000-0000-4000-8000-0000000000c2';
const T0 = Date.parse('2026-12-14T18:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

const started = (n: number, minutes: number, hold: number, check = CHECK) => ({
  id: `00000000-0000-4000-8000-00000000e${n}00`,
  kind: 'qr_checkout_started',
  at: at(minutes),
  data: {
    checkout_id: `00000000-0000-4000-8000-00000000f${n}00`,
    check_id: check,
    amount: 58000,
    tip: 5800,
    hold_until: at(hold),
  },
});
const ended = (n: number, minutes: number, outcome = 'captured') => ({
  id: `00000000-0000-4000-8000-00000000e${n}01`,
  kind: 'qr_checkout_ended',
  at: at(minutes),
  data: { checkout_id: `00000000-0000-4000-8000-00000000f${n}00`, outcome },
});
const qrPayment = (n: number, minutes: number, extra: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-00000000a${n}00`,
  check_id: CHECK,
  method: 'qr',
  amount: 58000,
  tip: 5800,
  created_at: at(minutes),
  ...extra,
});

function orderOf(
  events: unknown[],
  payments: unknown[] = [],
  checks: { id: string; paid: number; total: number }[] = [{ id: CHECK, paid: 0, total: 58000 }],
): Order {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    status: 'open',
    table_label: '4',
    events,
    payments,
    totals: {
      paid: checks.reduce((sum, c) => sum + c.paid, 0),
      due: checks.reduce((sum, c) => sum + c.total - c.paid, 0),
    },
    checks: checks.map((c) => ({
      id: c.id,
      seq: 1,
      status: c.paid >= c.total ? 'paid' : 'open',
      totals: { paid: c.paid, total: c.total, due: c.total - c.paid, tip: 0 },
    })),
  } as unknown as Order;
}

describe('a guest is paying a check by QR', () => {
  it('is active from the started event until its hold passes', () => {
    const order = orderOf([started(1, 0, 10)]);
    expect(activeQrCheckout(order, CHECK, T0 + 5 * 60_000)).toMatchObject({
      checkId: CHECK,
      amount: 58000,
      tip: 5800,
      capturing: false,
    });
    expect(activeQrCheckout(order, CHECK, T0 + 10 * 60_000)).toBeNull();
  });

  it('is judged on the server clock: a tablet running fast does not end the hold early (#908)', () => {
    const order = orderOf([started(1, 0, 10)]);
    // The tablet reads 12:00 + 11 min when the server says 12:00 + 5 min.
    const tablet = T0 + 11 * 60_000;
    expect(activeQrCheckout(order, CHECK, tablet)).toBeNull();
    noteServerTime(at(5), tablet);
    expect(activeQrCheckout(order, CHECK, tablet)).not.toBeNull();
    // Later on the same tablet clock, the hold does pass.
    expect(activeQrCheckout(order, CHECK, tablet + 6 * 60_000)).toBeNull();
    resetServerClock();
    expect(activeQrCheckout(order, CHECK, tablet)).toBeNull();
  });

  it('ends with the ended event of the same checkout', () => {
    const order = orderOf([started(1, 0, 10), ended(1, 2, 'cancelled')]);
    expect(activeQrCheckout(order, CHECK, T0 + 3 * 60_000)).toBeNull();
  });

  it('is about one check: another check of the order is not held', () => {
    const order = orderOf([started(1, 0, 10, OTHER_CHECK)]);
    expect(activeQrCheckout(order, CHECK, T0 + 60_000)).toBeNull();
    expect(activeQrCheckout(order, OTHER_CHECK, T0 + 60_000)).not.toBeNull();
  });

  it('is capturing when the payment is in the order and the ended event is not, even past the hold', () => {
    const order = orderOf([started(1, 0, 10)], [qrPayment(1, 3)]);
    expect(activeQrCheckout(order, CHECK, T0 + 20 * 60_000)).toMatchObject({ capturing: true });
  });

  it('is not capturing for a payment from before this checkout started', () => {
    const order = orderOf([started(1, 5, 15)], [qrPayment(1, 3)]);
    expect(activeQrCheckout(order, CHECK, T0 + 6 * 60_000)).toMatchObject({ capturing: false });
  });

  it('is not capturing for a payment that was reversed', () => {
    const order = orderOf([started(1, 0, 10)], [qrPayment(1, 3, { reversal: { at: at(4) } })]);
    expect(activeQrCheckout(order, CHECK, T0 + 5 * 60_000)).toMatchObject({ capturing: false });
  });

  it('ignores an event whose data is not what the contract says', () => {
    const bad = { ...started(1, 0, 10), data: { checkout_id: 7 } };
    expect(activeQrCheckout(orderOf([bad]), CHECK, T0 + 60_000)).toBeNull();
    expect(activeQrCheckout(orderOf([{ ...bad, data: null }]), CHECK, T0 + 60_000)).toBeNull();
  });
});

describe('a double charge', () => {
  it('is a check paid more than it owes', () => {
    expect(isOverpaid(orderOf([], [], [{ id: CHECK, paid: 116000, total: 58000 }]))).toBe(true);
    expect(isOverpaid(orderOf([], [], [{ id: CHECK, paid: 58000, total: 58000 }]))).toBe(false);
    expect(isOverpaid(orderOf([], [], [{ id: CHECK, paid: 0, total: 58000 }]))).toBe(false);
  });
});

describe('QR payments that landed', () => {
  it('lists the live QR payments, never a cash one or a reversed one', () => {
    const order = orderOf(
      [],
      [
        qrPayment(1, 1),
        qrPayment(2, 2, { method: 'cash' }),
        qrPayment(3, 3, { reversal: { at: at(4) } }),
      ],
    );
    expect(qrPayments(order).map((p) => p.id)).toEqual(['00000000-0000-4000-8000-00000000a100']);
  });

  it('tells each new one once, and nothing for what was there at the first look', () => {
    const first = orderOf([], [qrPayment(1, 1)]);
    const seen = new Set<string>();
    expect(newQrPayments([first], seen, false)).toEqual([]);
    const second = orderOf([], [qrPayment(1, 1), qrPayment(2, 2)]);
    expect(newQrPayments([second], seen, true)).toEqual([
      { paymentId: '00000000-0000-4000-8000-00000000a200', tableLabel: '4' },
    ]);
    expect(newQrPayments([second], seen, true)).toEqual([]);
  });
});
