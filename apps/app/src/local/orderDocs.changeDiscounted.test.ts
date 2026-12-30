import { centavos, type MenuItem, type ModifierGroup, type Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import {
  addLine,
  type Actor,
  discountLine,
  openOrder,
  PosError,
  removeLineDiscount,
  replaceLine,
} from './orderDocs';

/**
 * TM-2117 (proposed, recommended default, waiter loop r120): Ana's tacos with Harina (+$5.00) have
 * 20 % off that Marisol allowed; the guest wants Maíz. The changed dish is a new line, so:
 * - the same dish, count and price (Integral, also +$5.00; a note): the discount goes as it was,
 *   with its proof, and nobody types a PIN;
 * - another price: refused unless the discount is given again (a manager's proof for the new line),
 *   then the same percent and reason on the new price, one rounding, and no `discount_removed`.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-29T19:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const MARISOL = id(301);
const TORTILLA: ModifierGroup = {
  id: id(620),
  name: 'Tortilla',
  min_select: 1,
  max_select: 1,
  version: 1,
  options: [
    { id: id(621), name: 'Harina', price_delta: centavos(500) },
    { id: id(622), name: 'Maíz', price_delta: centavos(0) },
    { id: id(623), name: 'Integral', price_delta: centavos(500) },
  ],
};
const TACOS: MenuItem = {
  ...PASTOR,
  name: 'Tacos al pastor (orden de 3)',
  price: centavos(6500),
  modifier_group_ids: [TORTILLA.id],
};
const dish = (option: number, more: { qty?: number; note?: string | null } = {}) => ({
  item: TACOS,
  groups: [TORTILLA],
  options: [{ optionId: id(option) }],
  ...more,
});

/** $70.00 of tacos with Harina, 20 % Promoción allowed by Marisol: $56.00. */
function discounted(): { order: Order; lineId: string } {
  const open = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  const added = addLine(open, dish(621), ana(1));
  const lineId = added.lines?.[0]?.id ?? '';
  const order = discountLine(
    added,
    lineId,
    {
      kind: 'percent',
      percent: '20',
      reasonCode: 'promo',
      authorizedBy: MARISOL,
      authorizationProof: 'proof-for-the-harina-line',
    },
    ana(2),
  );
  expect(order.totals).toMatchObject({ discount: 1400, total: 5600 });
  return { order, lineId };
}

const counting = (order: Order) =>
  (order.lines ?? []).filter((l) => l.void == null && l.superseded_by == null);

describe('changing a dish with a discount (TM-2117)', () => {
  it('the same price keeps the very discount, its proof and its clock: no PIN', () => {
    const { order, lineId } = discounted();
    const was = order.lines?.[0];
    const changed = replaceLine(order, lineId, dish(623, { note: 'bien dorado' }), ana(3));
    const [now] = counting(changed);
    expect(now?.id).not.toBe(lineId);
    expect(now?.replaces_line_id).toBe(lineId);
    expect(now?.discount).toEqual(was?.discount);
    expect(now?.changed_at?.discount).toBe(was?.changed_at?.discount);
    expect(changed.totals).toMatchObject({ discount: 1400, total: 5600 });
    expect(changed.events ?? []).toEqual(order.events ?? []);
  });

  it('another price with no new approval is refused and nothing changes', () => {
    const { order, lineId } = discounted();
    let refused: unknown;
    try {
      replaceLine(order, lineId, dish(622), ana(3));
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(PosError);
    expect((refused as PosError).code).toBe('line_discounted');
  });

  it('another price with the approval given again: same percent and reason on $65.00', () => {
    const { order, lineId } = discounted();
    const changed = replaceLine(order, lineId, { ...dish(622), lineId: id(950) }, ana(3), {
      authorizedBy: MARISOL,
      authorizationProof: 'proof-for-the-maiz-line',
    });
    const [now] = counting(changed);
    expect(now?.id).toBe(id(950));
    expect(now?.discount).toMatchObject({
      kind: 'percent',
      percent: '20',
      reason_code: 'promo',
      by: id(300),
      authorized_by: MARISOL,
      authorization_proof: 'proof-for-the-maiz-line',
      at: now?.created_at,
    });
    expect(now?.changed_at?.discount).toBe(now?.created_at);
    // 20 % of $65.00 is $13.00, not the old $14.00; one rounding, in the totals engine.
    expect(now?.amounts).toMatchObject({ gross: 6500, discount: 1300 });
    expect(changed.totals).toMatchObject({ discount: 1300, total: 5200 });
    // One discount re-approved: the old version keeps its own, nothing says it was removed.
    expect(changed.lines?.find((l) => l.id === lineId)?.discount?.authorization_proof).toBe(
      'proof-for-the-harina-line',
    );
    expect((changed.events ?? []).filter((e) => e.kind === 'discount_removed')).toEqual([]);
  });

  it('a person who may discount gives it again on their own name', () => {
    const { order, lineId } = discounted();
    const changed = replaceLine(order, lineId, dish(622, { qty: 2 }), ana(3), {
      authorizedBy: null,
      authorizationProof: null,
    });
    const [now] = counting(changed);
    expect(now?.discount).toMatchObject({ by: id(300), authorized_by: null, percent: '20' });
    expect(changed.totals).toMatchObject({ discount: 2600, total: 10400 });
  });

  it('an amount bigger than the new price is refused', () => {
    const open = openOrder({ location: LOCATION, folio: 'A-0002', table: null }, ana());
    const added = addLine(open, dish(621), ana(1));
    const lineId = added.lines?.[0]?.id ?? '';
    const order = discountLine(
      added,
      lineId,
      { kind: 'amount', amount: 6800, reasonCode: 'promo' },
      ana(2),
    );
    expect(() =>
      replaceLine(order, lineId, dish(622), ana(3), {
        authorizedBy: null,
        authorizationProof: null,
      }),
    ).toThrow(expect.objectContaining({ code: 'discount_over_price' }) as Error);
  });

  it('a manager named without a proof proves nothing', () => {
    const { order, lineId } = discounted();
    expect(() =>
      replaceLine(order, lineId, dish(622), ana(3), {
        authorizedBy: MARISOL,
        authorizationProof: '',
      }),
    ).toThrow(expect.objectContaining({ code: 'authorization_needed' }) as Error);
  });

  it('a dish whose discount was taken off changes as any other', () => {
    const { order, lineId } = discounted();
    const plain = removeLineDiscount(order, lineId, ana(3));
    const changed = replaceLine(plain, lineId, dish(622), ana(4));
    expect(counting(changed)[0]?.discount ?? null).toBeNull();
    expect(changed.totals).toMatchObject({ discount: 0, total: 6500 });
  });
});
