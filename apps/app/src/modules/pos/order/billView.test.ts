import type { DecimalString, Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { splitEqual } from '../../../local/splitDocs';
import { billView } from './billView';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const TIPS = ['10', '15', '20'] as DecimalString[];

function twoDishes(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(403), label: '3' } },
    ana(),
  );
  return computeOrder(addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2)));
}

describe('the bill on screen (#1131)', () => {
  it('shows the dishes, the order total as computed, and the tip of each preset', () => {
    const order = twoDishes();
    const view = billView(order, undefined, TIPS);
    expect(view.seq).toBeNull();
    expect(view.rows.map((row) => row.name)).toEqual((order.lines ?? []).map((l) => l.name));
    expect(view.total).toBe(order.totals.total);
    expect(view.tips.map((tip) => tip.percent)).toEqual(TIPS);
    // 10 % of the total, whole centavos, rounded half up by @tamal/money.
    expect(view.tips[0]?.amount).toBe(Math.round(order.totals.total / 10));
  });

  it('leaves out a voided dish', () => {
    const order = twoDishes();
    const [first, ...rest] = order.lines ?? [];
    if (first === undefined) throw new Error('no line');
    const voided = {
      ...order,
      lines: [{ ...first, void: { at: '2026-12-19T18:05:00Z' } }, ...rest],
    } as unknown as Order;
    expect(billView(voided, undefined, []).rows).toHaveLength(rest.length);
  });

  it('a check of an equal split shows every dish and its own part of the total', () => {
    const split = splitEqual(twoDishes(), 2, ana(3));
    const second = split.checks.find((check) => check.seq === 2);
    if (second === undefined) throw new Error('no second check');
    const view = billView(split, second.id, TIPS);
    expect(view.seq).toBe(2);
    expect(view.total).toBe(second.totals.total);
    expect(view.rows).toHaveLength((split.lines ?? []).length);
  });

  it('says no tips when the location offers none', () => {
    expect(billView(twoDishes(), undefined, []).tips).toEqual([]);
  });
});
