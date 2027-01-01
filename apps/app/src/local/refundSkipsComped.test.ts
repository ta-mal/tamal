import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { refundableLines, refundAmount, standingRefunds } from './dishRefund';
import { AGUA, GRINGA, id, LOCATION_ID } from './fixtures.testing';
import {
  addLine,
  type Actor,
  closeIfPaid,
  discountLine,
  openOrder,
  PosError,
  sendLines,
} from './orderDocs';
import { addPayment } from './paymentDocs';
import { recordDishRefund } from './refundDocs';

/**
 * #1750 (proposed, recommended default "devolver-sin-cortesia"): "Devolver un platillo" never
 * offers a unit a courtesy freed. 2 Gringas ($65.00 each), one of them a courtesy, and an agua,
 * paid and closed: the sheet offers the Gringa paid for (and the agua); once it is back, the
 * Gringas are gone from the sheet. A Gringa line made free whole is never offered. A refund that
 * names a free unit anyway (an older tablet) is over: the server flags it, the rule gives it $0.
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

/** The table's bill with `free` of its 2 Gringas a courtesy (none: the whole line), closed. */
function closedTable(free?: number): { order: Order; gringa: string; agua: string } {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  const two = addLine(empty, { item: GRINGA, qty: 2 }, ana(1));
  const both = addLine(two, { item: AGUA }, ana(2));
  const sent = sendLines(
    both,
    (both.lines ?? []).map((l) => l.id),
    null,
    ana(3),
  );
  const gringa = sent.lines?.find((l) => l.menu_item_id === GRINGA.id)?.id ?? '';
  const agua = sent.lines?.find((l) => l.menu_item_id === AGUA.id)?.id ?? '';
  const comped = discountLine(sent, gringa, comp(free), ana(10));
  const total = comped.totals.total;
  const paid = addPayment(
    comped,
    { checkId: comped.checks[0]?.id ?? '', method: 'cash', amount: total, tip: 0, tendered: total },
    ana(11),
    SHIFT,
  );
  return { order: closeIfPaid(paid, ana(12)), gringa, agua };
}

function refund(order: Order, lineId: string, n: number): Order {
  return recordDishRefund(
    order,
    {
      eventId: id(960 + n),
      paymentId: order.payments?.[0]?.id ?? '',
      shiftId: SHIFT,
      items: [{ lineId, qty: '1' }],
      withTip: false,
      reasonCode: 'no_llego',
      authorizedBy: id(301),
      authorizationProof: 'proof',
    },
    ana(20 + n),
  );
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'no refusal';
}

const offered = (order: Order) =>
  Object.fromEntries(refundableLines(order).map((l) => [l.lineId, l.unitsLeft]));

describe('Devolver un platillo never offers a unit a courtesy freed (#1750)', () => {
  it('1 of 2 free: offers the one paid for, and nothing more once it is back', () => {
    const { order, gringa, agua } = closedTable(1);
    expect(offered(order)).toEqual({ [gringa]: 1, [agua]: 1 });
    expect(refundAmount(order, [{ lineId: gringa, qty: '1' }])).toBe(6500);
    expect(refundAmount(order, [{ lineId: gringa, qty: '2' }])).toBeNull();
    const back = refund(order, gringa, 1);
    expect(offered(back)).toEqual({ [agua]: 1 });
    expect(refundAmount(back, [{ lineId: gringa, qty: '1' }])).toBeNull();
    expect(refusal(() => refund(back, gringa, 2))).toBe('dish_not_refundable');
  });

  it('a Gringa line free whole is never offered', () => {
    const { order, gringa, agua } = closedTable();
    expect(order.lines?.find((l) => l.id === gringa)?.amounts.net).toBe(0);
    expect(offered(order)).toEqual({ [agua]: 1 });
    expect(refundAmount(order, [{ lineId: gringa, qty: '1' }])).toBeNull();
    expect(refusal(() => refund(order, gringa, 1))).toBe('dish_not_refundable');
  });

  it('both Gringas given back at $65.00 by an older tablet use up the one paid for', () => {
    const { order, gringa, agua } = closedTable(1);
    const back = refund(order, gringa, 1);
    // a 0.29.0 tablet named both units for the paid one's $65.00 (honest under #1744)
    const old: Order = {
      ...back,
      events: (back.events ?? []).map((e) =>
        e.kind === 'dish_refunded'
          ? { ...e, data: { ...e.data, items: [{ line_id: gringa, qty: '2' }] } }
          : e,
      ),
    };
    expect(standingRefunds(old).map((r) => [r.computed, r.over])).toEqual([[6500, true]]);
    expect(offered(old)).toEqual({ [agua]: 1 });
    expect(refundAmount(old, [{ lineId: gringa, qty: '1' }])).toBeNull();
  });

  it('a refund of the free one written by an older tablet is over, worth $0.00', () => {
    const { order, gringa } = closedTable(1);
    const back = refund(order, gringa, 1);
    const stale: Order = {
      ...back,
      events: [
        ...(back.events ?? []),
        ...(back.events ?? [])
          .filter((e) => e.kind === 'dish_refunded')
          .map((e) => ({
            ...e,
            id: id(970),
            at: new Date(T + 30).toISOString(),
            data: { ...e.data, amount: 0 },
          })),
      ],
    };
    expect(standingRefunds(stale).map((r) => [r.computed, r.over])).toEqual([
      [6500, false],
      [0, true],
    ]);
  });
});
