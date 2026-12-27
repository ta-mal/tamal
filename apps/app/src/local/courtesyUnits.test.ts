import { describe, expect, it } from 'vitest';
import { refundAmount } from './dishRefund';
import { AGUA, GRINGA, id, LOCATION_ID } from './fixtures.testing';
import {
  addLine,
  type Actor,
  closeIfPaid,
  discountLine,
  openOrder,
  PosError,
  removeLineDiscount,
  reopenOrder,
  sendLines,
} from './orderDocs';
import { addPayment, type PaymentInput } from './paymentDocs';
import { recordDishRefund } from './refundDocs';

/**
 * #1744 (proposed, recommended default "cortesia-por-plato", waiter loop r35): Cortesía on 1 of
 * 2 Gringas sent back cold. Only that unit is free, recorded as a courtesy (never an amount
 * discount). A line of one works as before. A unit already paid or refunded cannot be comped:
 * the existing guards refuse it (`paid_over_total`, `order_not_open`).
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-27T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);
const comp = (qty?: number) => ({
  kind: 'courtesy' as const,
  ...(qty === undefined ? {} : { qty }),
  reasonCode: 'complaint',
  authorizedBy: id(301),
  authorizationProof: 'proof',
});

/** 2 x Gringa ($65.00 each) on one sent line and an agua: the table's bill. */
function table() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  const two = addLine(empty, { item: GRINGA, qty: 2 }, ana(1));
  const both = addLine(two, { item: AGUA }, ana(2));
  return sendLines(
    both,
    (both.lines ?? []).map((l) => l.id),
    null,
    ana(3),
  );
}

const gringaOf = (order: ReturnType<typeof table>) =>
  order.lines?.find((l) => l.menu_item_id === GRINGA.id);

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'no refusal';
}

const pay = (order: ReturnType<typeof table>, amount: number): PaymentInput => ({
  checkId: order.checks[0]?.id ?? '',
  method: 'cash',
  amount,
  tip: 0,
  tendered: amount,
});

describe('a courtesy on some of a dish’s units (#1744)', () => {
  it('comps 1 of 2: the total drops by one unit and it is a courtesy', () => {
    const order = table();
    const before = order.totals.total;
    const line = gringaOf(order);
    const after = discountLine(order, line?.id ?? '', comp(1), ana(10));
    const comped = gringaOf(after);
    expect(comped?.discount).toMatchObject({ kind: 'courtesy', qty: 1, reason_code: 'complaint' });
    expect(comped?.discount?.amount ?? null).toBeNull();
    expect(comped?.amounts).toMatchObject({ gross: 13000, discount: 6500, net: 6500 });
    expect(after.totals.total).toBe(before - 6500);
  });

  it('a courtesy with no qty still frees the whole line, as before', () => {
    const order = table();
    const after = discountLine(order, gringaOf(order)?.id ?? '', comp(), ana(10));
    expect(gringaOf(after)?.discount?.qty ?? null).toBeNull();
    expect(gringaOf(after)?.amounts.net).toBe(0);
  });

  it('refuses all the units, more, none or a part of one: that is no "some of them"', () => {
    const order = table();
    const lineId = gringaOf(order)?.id ?? '';
    for (const qty of [2, 3, 0, 1.5]) {
      expect(refusal(() => discountLine(order, lineId, comp(qty), ana(10)))).toBe(
        'courtesy_qty_invalid',
      );
    }
    const agua = order.lines?.find((l) => l.menu_item_id === AGUA.id)?.id ?? '';
    expect(refusal(() => discountLine(order, agua, comp(1), ana(10)))).toBe('courtesy_qty_invalid');
  });

  it('refuses some of a weighed line, even at a whole number of kilos', () => {
    const order = table();
    const lineId = gringaOf(order)?.id ?? '';
    const kilos = {
      ...order,
      lines: (order.lines ?? []).map((l) => (l.id === lineId ? { ...l, sold_by_weight: true } : l)),
    };
    expect(refusal(() => discountLine(kilos, lineId, comp(1), ana(10)))).toBe(
      'courtesy_qty_invalid',
    );
  });

  it('only a courtesy takes a qty', () => {
    const order = table();
    const lineId = gringaOf(order)?.id ?? '';
    const tenOff = { ...comp(1), kind: 'percent' as const, percent: '10' };
    expect(refusal(() => discountLine(order, lineId, tenOff, ana(10)))).toBe('discount_invalid');
  });

  it('the unit not yet paid can be comped; once both are paid, neither can', () => {
    const order = table();
    const lineId = gringaOf(order)?.id ?? '';
    // the agua and one Gringa paid: the other is still owed, so comping it leaves nothing due
    const some = addPayment(order, pay(order, order.totals.total - 6500), ana(5), SHIFT);
    expect(discountLine(some, lineId, comp(1), ana(10)).totals.due).toBe(0);
    const all = addPayment(order, pay(order, order.totals.total), ana(5), SHIFT);
    const open = { ...all, status: 'open' as const };
    expect(refusal(() => discountLine(open, lineId, comp(1), ana(10)))).toBe('paid_over_total');
  });

  it('a refunded unit cannot be comped: closed, or reopened and paid in full', () => {
    const order = table();
    const lineId = gringaOf(order)?.id ?? '';
    const paid = addPayment(order, pay(order, order.totals.total), ana(5), SHIFT);
    const closed = closeIfPaid(paid, ana(6));
    expect(closed.status).toBe('closed');
    const refunded = recordDishRefund(
      closed,
      {
        eventId: id(960),
        paymentId: paid.payments?.[0]?.id ?? '',
        shiftId: SHIFT,
        items: [{ lineId, qty: '1' }],
        withTip: false,
        reasonCode: 'complaint',
        authorizedBy: id(301),
        authorizationProof: 'proof',
      },
      ana(7),
    );
    expect(refusal(() => discountLine(refunded, lineId, comp(1), ana(10)))).toBe('order_not_open');
    const reopened = reopenOrder(
      refunded,
      {
        eventId: id(961),
        reasonCode: 'mistake',
        authorizedBy: id(301),
        authorizationProof: 'proof',
      },
      ana(8),
    );
    expect(refusal(() => discountLine(reopened, lineId, comp(1), ana(10)))).toBe('paid_over_total');
  });

  it('a refund gives back the Gringa paid for at its whole price; the free one is not offered', () => {
    const order = table();
    const lineId = gringaOf(order)?.id ?? '';
    const comped = discountLine(order, lineId, comp(1), ana(10));
    const paid = addPayment(comped, pay(comped, comped.totals.total), ana(11), SHIFT);
    const closed = closeIfPaid(paid, ana(12));
    expect(refundAmount(closed, [{ lineId, qty: '1' }])).toBe(6500);
    // #1750: the free one cost nothing, so it cannot be given back
    expect(refundAmount(closed, [{ lineId, qty: '2' }])).toBeNull();
  });

  it('taking it off leaves the trail with how many', () => {
    const order = table();
    const lineId = gringaOf(order)?.id ?? '';
    const comped = discountLine(order, lineId, comp(1), ana(10));
    const back = removeLineDiscount(comped, lineId, ana(11));
    expect(back.totals.total).toBe(order.totals.total);
    const trail = back.events?.find((e) => e.kind === 'discount_removed');
    expect(trail?.data).toMatchObject({ line_id: lineId, kind: 'courtesy', qty: 1 });
  });
});
