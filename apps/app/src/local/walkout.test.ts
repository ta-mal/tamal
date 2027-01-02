import type { Centavos, Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { owingOrdersOf } from './corteOwingOrders';
import { id, LOCATION_ID } from './fixtures.testing';
import {
  saleTax,
  saleTotal,
  standingWalkout,
  walkoutAmount,
  walkoutDiffers,
  walkoutOffered,
} from './walkout';

/**
 * #1994 (proposed, "fuga-gerente"): the tablet's twin of `tamal_pos_core.walkout`. The corte's
 * shared cases (`vectors/shift_report.json`, case `walkouts`) prove both read the same; these
 * pin each rule on its own.
 */
const AT = '2026-12-28T20:00:40Z';
const MANAGER = id(301);

function walk(n: number, more: Partial<OrderEvent> = {}): OrderEvent {
  return {
    id: id(500 + n),
    kind: 'walked_out',
    at: AT,
    by: id(11),
    authorized_by: MANAGER,
    device_id: id(900),
    data: { cycle: 0, amount: 8000 },
    ...more,
  };
}

function bill(
  more: { total?: number; tax?: number; due?: number } = {},
  events: OrderEvent[] = [walk(1)],
  status: Order['status'] = 'closed',
  reopenCount = 0,
): Order {
  const total = more.total ?? 13000;
  const due = more.due ?? 8000;
  return {
    id: id(9),
    location_id: LOCATION_ID,
    status,
    folio: 'A-1',
    lines: [],
    checks: [],
    payments: [],
    events,
    reopen_count: reopenCount,
    totals: {
      gross: total,
      subtotal: total - (more.tax ?? 1793),
      discount: 0,
      tax: more.tax ?? 1793,
      total,
      tip: 0,
      paid: total - due,
      due,
    },
  } as unknown as Order;
}

describe('which walkout counts (standingWalkout)', () => {
  it('a closed bill that still owes, with a manager on a walkout of its cycle', () => {
    const order = bill();
    expect(standingWalkout(order)?.id).toBe(id(501));
    expect(walkoutAmount(order)).toBe(8000);
  });

  it('none on an open bill, or a closed one that owes nothing', () => {
    expect(standingWalkout(bill({}, [walk(1)], 'open'))).toBeNull();
    expect(walkoutAmount(bill({ due: 0 }))).toBe(0);
  });

  it('none with no manager, or one the server marked and nobody vouched for', () => {
    expect(walkoutAmount(bill({}, [walk(1, { authorized_by: null })]))).toBe(0);
    expect(walkoutAmount(bill({}, [walk(1, { unproven: true })]))).toBe(0);
    const vouch = {
      ...walk(2),
      kind: 'event_vouched',
      data: { event_id: id(501) },
    } as OrderEvent;
    expect(walkoutAmount(bill({}, [walk(1, { unproven: true }), vouch]))).toBe(8000);
  });

  it('none from an earlier cycle (the bill was reopened since), nor with no cycle', () => {
    expect(walkoutAmount(bill({}, [walk(1)], 'closed', 1))).toBe(0);
    const reopened = { ...walk(3), kind: 'reopened', data: { cycle: 1 } } as OrderEvent;
    expect(walkoutAmount(bill({}, [walk(1), reopened]))).toBe(0);
    expect(walkoutAmount(bill({}, [walk(1, { data: { amount: 8000 } })]))).toBe(0);
    expect(walkoutAmount(bill({}, [walk(1, { data: { cycle: '0' } })]))).toBe(0);
    const cycle1 = walk(1, { data: { cycle: 1, amount: 8000 } });
    expect(walkoutAmount(bill({}, [cycle1], 'closed', 1))).toBe(8000);
  });

  // round 1 (security): the manager's proof signs `data.amount`; nothing above it leaves sales
  it('none without a signed amount above 0; the amount is the due up to the signed amount', () => {
    expect(walkoutAmount(bill({}, [walk(1, { data: { cycle: 0 } })]))).toBe(0);
    for (const amount of [0, -5, 1.5, '8000', true]) {
      expect(walkoutAmount(bill({}, [walk(1, { data: { cycle: 0, amount } })]))).toBe(0);
    }
    const signed70 = walk(1, { data: { cycle: 0, amount: 7000 } });
    expect(walkoutAmount(bill({}, [signed70]))).toBe(7000);
    expect(walkoutDiffers(bill({}, [signed70]))).toBe(true);
    const signed90 = walk(1, { data: { cycle: 0, amount: 9000 } });
    expect(walkoutAmount(bill({}, [signed90]))).toBe(8000);
    expect(walkoutDiffers(bill({}, [signed90]))).toBe(true);
    expect(walkoutDiffers(bill())).toBe(false);
    expect(walkoutDiffers(bill({}, []))).toBe(false);
  });

  it('the earliest by instant, then id', () => {
    const later = walk(1, { at: '2026-12-28T20:00:41Z' });
    const earlier = walk(2, { at: '2026-12-28T14:00:40.500-06:00' });
    expect(standingWalkout(bill({}, [later, earlier]))?.id).toBe(id(502));
    expect(standingWalkout(bill({}, [walk(4), walk(3)]))?.id).toBe(id(503));
  });
});

describe('when "Se fue sin pagar" is offered (walkoutOffered)', () => {
  const NOW = Date.parse(AT);
  const sentLine = { id: id(1), sent_at: AT } as unknown as NonNullable<Order['lines']>[number];
  const open = (more: Partial<Order>): Order => ({ ...bill({}, [], 'open'), ...more });
  it('an open bill that owes, with a dish sent or a payment standing', () => {
    expect(walkoutOffered(open({ lines: [sentLine] }), NOW)).toBe(true);
    const pay = { id: id(2), amount: 5000 } as unknown as NonNullable<Order['payments']>[number];
    expect(walkoutOffered(open({ payments: [pay] }), NOW)).toBe(true);
  });

  it('not with nothing sent or paid, nothing owed, a closed bill, or a guest paying by QR', () => {
    expect(walkoutOffered(open({}), NOW)).toBe(false);
    const paidUp = {
      ...open({ lines: [sentLine] }),
      totals: { ...bill().totals, due: 0 as Centavos },
    };
    expect(walkoutOffered(paidUp, NOW)).toBe(false);
    expect(walkoutOffered({ ...bill(), lines: [sentLine] }, NOW)).toBe(false);
    const qr = {
      ...walk(9),
      kind: 'qr_checkout_started',
      data: {
        checkout_id: id(952),
        check_id: id(1),
        amount: 8000,
        tip: 0,
        hold_until: '2026-12-28T21:00:00Z',
      },
    } as OrderEvent;
    const check = { id: id(1), status: 'open' } as unknown as Order['checks'][number];
    const paying = open({ lines: [sentLine], events: [qr], checks: [check] });
    expect(walkoutOffered(paying, NOW)).toBe(false);
  });
});

describe('a walkout bill is not listed again as one that still owes (owingOrdersOf)', () => {
  it('only a closed bill that owes with no walkout standing is listed', () => {
    const walked = bill();
    const marked = { ...bill({}, [walk(1, { unproven: true })]), id: id(10), folio: 'A-2' };
    const plain = { ...bill({}, []), id: id(11), folio: 'A-3' };
    expect(owingOrdersOf([walked, marked, plain]).map((r) => r.folio)).toEqual(['A-2', 'A-3']);
  });
});

describe('what is a sale (saleTotal, saleTax)', () => {
  it('the total and IVA less the walkout and its share of IVA, rounded once half up', () => {
    const order = bill();
    expect(saleTotal(order)).toBe(5000);
    // 1793 * 8000 / 13000 = 1103.38 -> 1103; 1793 - 1103 = 690
    expect(saleTax(order)).toBe(690);
  });

  it('rounds a half up', () => {
    // 3 * 1 / 2 = 1.5 -> 2
    expect(saleTax(bill({ total: 2, tax: 3, due: 1 }))).toBe(1);
  });

  it('a whole walkout is no sale and no IVA; no walkout keeps the bill', () => {
    const whole = bill({ due: 13000 }, [walk(1, { data: { cycle: 0, amount: 13000 } })]);
    expect(saleTotal(whole)).toBe(0);
    expect(saleTax(whole)).toBe(0);
    const none = bill({}, []);
    expect(saleTotal(none)).toBe(13000);
    expect(saleTax(none)).toBe(1793);
  });

  it('never below zero when the bill owes more than its total', () => {
    const over = bill({ total: 1000, tax: 138, due: 1500 });
    expect(walkoutAmount(over)).toBe(1500 as Centavos);
    expect(saleTotal(over)).toBe(0);
    expect(saleTax(over)).toBe(0);
  });
});
