import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { stageOf } from '../modules/pos/orders';
import { closeIfPaid, isPaidInFull } from './orderDocs';

const CHECK = '00000000-0000-4000-8000-0000000000c1';
const T0 = Date.parse('2026-12-14T18:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const ACTOR = { by: '00000000-0000-4000-8000-000000000300', deviceId: 'd', now: T0 + 5 * 60_000 };

const started = {
  id: '00000000-0000-4000-8000-00000000e100',
  kind: 'qr_checkout_started',
  at: at(0),
  by: ACTOR.by,
  device_id: 'qr',
  data: {
    checkout_id: '00000000-0000-4000-8000-00000000f100',
    check_id: CHECK,
    amount: 58000,
    tip: 5800,
    hold_until: at(10),
  },
};
const ended = {
  id: '00000000-0000-4000-8000-00000000e101',
  kind: 'qr_checkout_ended',
  at: at(3),
  by: ACTOR.by,
  device_id: 'qr',
  data: { checkout_id: '00000000-0000-4000-8000-00000000f100', outcome: 'captured' },
};

/** A table whose only check a guest paid by QR: everything paid, nothing due, still open. */
function paidByQr(events: unknown[]): Order {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    status: 'open',
    updated_at: at(2),
    events,
    lines: [],
    payments: [
      {
        id: '00000000-0000-4000-8000-00000000a100',
        check_id: CHECK,
        method: 'qr',
        amount: 58000,
        tip: 5800,
        created_at: at(2),
      },
    ],
    checks: [
      {
        id: CHECK,
        seq: 1,
        status: 'paid',
        totals: { paid: 58000, total: 58000, due: 0, tip: 5800 },
      },
    ],
    totals: { paid: 58000, total: 58000, due: 0, tip: 5800 },
  } as unknown as Order;
}

describe('closing a table a guest paid by QR', () => {
  it('waits while the capture is not confirmed', () => {
    const order = paidByQr([started]);
    expect(isPaidInFull(order)).toBe(true);
    expect(closeIfPaid(order, ACTOR)).toBe(order);
    // Paid and not yet confirmed: "Cobrando por QR…", not "Pagando por QR…" (#908).
    expect(stageOf(order, ACTOR.now)).toBe('qrCapturing');
  });

  it('closes once the checkout ended as captured', () => {
    const order = paidByQr([started, ended]);
    expect(closeIfPaid(order, ACTOR).status).toBe('closed');
    expect(stageOf(order, ACTOR.now)).toBe('settled');
  });

  it('does not close on cash paid while a guest is still paying by QR', () => {
    const cash = {
      ...paidByQr([started]),
      payments: [
        { id: 'p-cash', check_id: CHECK, method: 'cash', amount: 58000, created_at: at(1) },
      ],
    } as unknown as Order;
    // Before the guest's payment exists nothing says "capturing": the live checkout holds it.
    expect(closeIfPaid(cash, ACTOR)).toBe(cash);
    // Once the hold has passed with no payment of the guest, the close goes through.
    expect(closeIfPaid(cash, { ...ACTOR, now: T0 + 11 * 60_000 }).status).toBe('closed');
  });

  it('does not close a check paid twice, and does not call it settled', () => {
    const twice = {
      ...paidByQr([started, ended]),
      checks: [
        {
          id: CHECK,
          seq: 1,
          status: 'paid',
          totals: { paid: 116000, total: 58000, due: -58000, tip: 0 },
        },
      ],
      totals: { paid: 116000, total: 58000, due: -58000, tip: 0 },
    } as unknown as Order;
    expect(closeIfPaid(twice, ACTOR)).toBe(twice);
    expect(stageOf(twice, ACTOR.now)).toBe('paying');
  });

  it('shows "paying by QR" before any payment, then "settled" after the end', () => {
    const waiting = {
      ...paidByQr([started]),
      payments: [],
      checks: [
        {
          id: CHECK,
          seq: 1,
          status: 'open',
          totals: { paid: 0, total: 58000, due: 58000, tip: 0 },
        },
      ],
      totals: { paid: 0, total: 58000, due: 58000, tip: 0 },
    } as unknown as Order;
    expect(stageOf(waiting, T0 + 60_000)).toBe('qr');
    expect(stageOf(waiting, T0 + 11 * 60_000)).toBe('open');
  });
});
