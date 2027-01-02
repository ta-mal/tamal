import type { Centavos, MenuItem, Order, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, discountLine, openOrder, type LineInput } from './orderDocs';
import { addPayment } from './paymentDocs';
import { type InputFor, repriceUnsent } from './repriceUnsent';

/**
 * TM-2129 review: the unsent lines a reprice must leave as they are, and the lines it must never
 * join. Pure: the order as `orderDocs` makes it, the menu as `inputFor` gives it.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-29T18:00:00Z');
const DEVICE = id(900);
const ANA = id(300);
const LUIS = id(301);
const by = (who: string, offset: number): Actor => ({ by: who, deviceId: DEVICE, now: T + offset });

function open(): Order {
  return openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    by(ANA, 0),
  );
}

/** The menu now: each dish at `price`, every other field as the order's line has it. */
function menuAt(menu: Record<string, MenuItem>): InputFor {
  return (line: OrderLine, qty?: number): LineInput | null => {
    const item = menu[line.menu_item_id];
    if (item === undefined) return null;
    const counted = line.sold_by_weight !== true;
    return {
      item,
      ...(counted ? { qty: qty ?? Number(line.qty) } : { weightKg: String(line.qty) }),
      ...(item.open_price === true ? { unitPrice: line.price } : {}),
    };
  };
}

const live = (order: Order): OrderLine[] =>
  (order.lines ?? []).filter((l) => l.void == null && l.superseded_by == null);
const RAISED = { ...GRINGA, price: 7500 as Centavos };

describe('what a reprice leaves alone (TM-2129)', () => {
  it.each([
    ['rise', 7500],
    ['drop', 5500],
  ])('a %s never changes what a paid check charges', (_, price) => {
    const order = addLine(open(), { item: GRINGA }, by(ANA, 1));
    const check = order.checks[0]?.id ?? '';
    const paid = addPayment(
      order,
      { checkId: check, method: 'cash', amount: 6500, tip: 0, tendered: 6500 },
      by(ANA, 2),
      id(700),
    );
    expect(paid.checks[0]?.status).toBe('paid');

    const after = repriceUnsent(
      paid,
      menuAt({ [GRINGA.id]: { ...GRINGA, price: price as Centavos } }),
      DEVICE,
      T + 3,
    );

    expect(after.order).toBe(paid);
    expect(after.changes).toEqual([]);
  });

  it('a discounted line keeps its price (the proof is for its id)', () => {
    let order = addLine(open(), { item: GRINGA }, by(ANA, 1));
    const lineId = live(order)[0]?.id ?? '';
    order = discountLine(
      order,
      lineId,
      { kind: 'percent', percent: '10', reasonCode: 'x' },
      by(ANA, 2),
    );

    const after = repriceUnsent(order, menuAt({ [GRINGA.id]: RAISED }), DEVICE, T + 3);

    expect(after.order).toBe(order);
  });

  it('an open price keeps what was typed and takes only the new name', () => {
    const OPEN = { ...PASTOR, open_price: true, price: 0 as Centavos };
    const order = addLine(open(), { item: OPEN, unitPrice: 4000 }, by(ANA, 1));
    const renamed = { ...OPEN, name: 'Taco del día', price: 2000 as Centavos };

    const after = repriceUnsent(order, menuAt({ [PASTOR.id]: renamed }), DEVICE, T + 3);

    expect(live(after.order)[0]).toMatchObject({ name: 'Taco del día', price: 4000 });
    expect(after.changes).toEqual([]);
  });
});

describe('what a reprice never joins (TM-2129)', () => {
  /** Ana's Gringa rung before the change and Luis's after it, on this tablet. */
  function twoPeople(): Order {
    const order = addLine(open(), { item: GRINGA }, by(ANA, 1));
    return addLine(order, { item: RAISED }, by(LUIS, 2));
  }

  it("one person's line never joins another's", () => {
    const after = repriceUnsent(twoPeople(), menuAt({ [GRINGA.id]: RAISED }), DEVICE, T + 3);

    const lines = live(after.order);
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => [l.created_by, l.price, l.qty])).toEqual(
      expect.arrayContaining([
        [ANA, 7500, '1'],
        [LUIS, 7500, '1'],
      ]),
    );
  });

  it('a line the caller keeps apart (an Enviar of some lines only) stays its own', () => {
    let order = addLine(open(), { item: GRINGA }, by(ANA, 1));
    order = addLine(order, { item: RAISED }, by(ANA, 2));
    const [old] = live(order);

    const after = repriceUnsent(
      order,
      menuAt({ [GRINGA.id]: RAISED }),
      DEVICE,
      T + 3,
      (twin, line) => (twin.id === old?.id) === (line.id === old?.id),
    );

    expect(live(after.order)).toHaveLength(2);
    expect(after.moved.get(old?.id ?? '')).not.toBe(live(order)[1]?.id);
  });

  it('a weighed dish takes the price but never joins', () => {
    const KILO = { ...PASTOR, sold_by_weight: true, price: 40000 as Centavos };
    let order = addLine(open(), { item: KILO, weightKg: '0.5' }, by(ANA, 1));
    order = addLine(
      order,
      { item: { ...KILO, price: 50000 as Centavos }, weightKg: '0.5' },
      by(ANA, 2),
    );

    const after = repriceUnsent(
      order,
      menuAt({ [PASTOR.id]: { ...KILO, price: 50000 as Centavos } }),
      DEVICE,
      T + 3,
    );

    const lines = live(after.order);
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.price === 50000)).toBe(true);
  });
});
