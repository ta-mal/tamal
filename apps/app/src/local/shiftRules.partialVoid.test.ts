import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import {
  type Actor,
  addLine,
  openOrder,
  sendLines,
  voidedGross,
  voidedQty,
  voidLine,
} from './orderDocs';
import { kitchenVoids } from './corteVoids';

/**
 * #1309: a void of some of a line's units counts those units and what they cost in the corte,
 * not the whole line it left (the line of the units that stay is a sale). The server counts the
 * same (`tamal_pos_core.voided_qty`).
 */

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const base = {
  reasonCode: 'customer_changed_mind',
  wasPrepared: true,
  authorizedBy: id(301),
  authorizationProof: 'wXI8ZoK7JfwaeFwI6QiluHLVjt2yWmCg7plN7hHS0jw=',
};

/** `qty` tacos at $25.00 on one line, sent in one round. */
function sent(qty: number) {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  const order = addLine(empty, { item: PASTOR, qty }, ana(1));
  return sendLines(
    order,
    (order.lines ?? []).map((l) => l.id),
    null,
    ana(10),
    id(777),
  );
}

describe('the corte counts the units a void took (#1309)', () => {
  it('1 of 2: one unit and its amount', () => {
    const order = sent(2);
    const after = voidLine(order, order.lines?.[0]?.id ?? '', { ...base, qty: 1 }, ana(50));
    expect(kitchenVoids([after])).toEqual({ count: 1, amount: 2500 });
    expect(voidedGross(after, after.lines?.[0] ?? ({} as never))).toBe(2500);
  });

  it('2 of 3: two units and their amount', () => {
    const order = sent(3);
    const after = voidLine(order, order.lines?.[0]?.id ?? '', { ...base, qty: 2 }, ana(50));
    expect(kitchenVoids([after])).toEqual({ count: 1, amount: 5000 });
  });

  it('two partial voids on one line: one unit each', () => {
    const order = sent(3);
    const first = voidLine(order, order.lines?.[0]?.id ?? '', { ...base, qty: 1 }, ana(50));
    const second = voidLine(first, first.lines?.[1]?.id ?? '', { ...base, qty: 1 }, ana(60));
    expect(kitchenVoids([second])).toEqual({ count: 2, amount: 5000 });
    expect(voidedQty(second, second.lines?.[0] ?? ({} as never))).toBe('1');
    expect(voidedQty(second, second.lines?.[1] ?? ({} as never))).toBe('1');
  });

  it('a full void counts the whole line', () => {
    const order = sent(2);
    const after = voidLine(order, order.lines?.[0]?.id ?? '', base, ana(50));
    expect(kitchenVoids([after])).toEqual({ count: 1, amount: 5000 });
  });
});
