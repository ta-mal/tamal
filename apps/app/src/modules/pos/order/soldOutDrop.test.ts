import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, discountOrder, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { splitByItem, splitEqual } from '../../../local/splitDocs';
import { droppableSoldOut } from './soldOutDrop';

/**
 * #1626 (skeptic rounds 4 and 5): a sold-out dish nobody sent comes off before Cobrar only when a
 * payment does not refuse its removal; otherwise it stays, as charged, and the cashier can pay.
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

/** A taco ($25.00) and a gringa ($65.00), both unsent; the gringa is the sold-out one. */
function table(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  return addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
}

const gringa = (order: Order) => {
  const line = (order.lines ?? []).find((l) => l.menu_item_id === GRINGA.id);
  if (line === undefined) throw new Error('no gringa');
  return [{ key: 'g', line }];
};

function pay(order: Order, seq: number, amount: number): Order {
  const check = order.checks.find((c) => c.seq === seq);
  return addPayment(
    order,
    {
      checkId: check?.id ?? '',
      method: 'cash',
      amount,
      tip: 0,
      tendered: amount,
      mayAllowBigTip: true,
    },
    ana(10),
    id(700),
  );
}

const byDish = (order: Order) =>
  splitByItem(
    order,
    2,
    new Map((order.lines ?? []).map((line, index) => [line.id, index + 1])),
    ana(5),
  );

describe('droppableSoldOut', () => {
  it('takes off the dish when nothing is paid', () => {
    const order = table();
    expect([...droppableSoldOut(order, gringa(order))]).toEqual(['g']);
  });

  it('keeps the dish once a part of an equal split is paid', () => {
    const paid = pay(splitEqual(table(), 2, ana(5)), 1, 4500);
    expect(droppableSoldOut(paid, gringa(paid)).size).toBe(0);
  });

  it('takes off the dish of an unpaid check while the other check is paid', () => {
    const paid = pay(byDish(table()), 1, 2500);
    expect([...droppableSoldOut(paid, gringa(paid))]).toEqual(['g']);
  });

  it('keeps the dish when an order discount would move onto the paid check', () => {
    const off = discountOrder(
      table(),
      { kind: 'amount', amount: 2000, reasonCode: 'cortesia' },
      ana(3),
    );
    const split = byDish(off);
    const due = split.checks.find((c) => c.seq === 1)?.totals.due ?? 0;
    const paid = pay(split, 1, due);
    expect(droppableSoldOut(paid, gringa(paid)).size).toBe(0);
  });
});
