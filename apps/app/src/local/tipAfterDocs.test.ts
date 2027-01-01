import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { addLine, type Actor, closeIfPaid, openOrder, PosError } from './orderDocs';
import { addPayment } from './paymentDocs';
import { addTipAfter, isBigTipAfter, isTipOnly, type TipAfterInput } from './tipAfterDocs';

/**
 * #2043 (proposed, waiter loop r106): "Agregar propina" on a closed bill adds one payment that
 * carries only the tip; the bill stays closed and paid, the sale unchanged.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-29T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);

/** A $90.00 check (taco $25.00 + gringa $65.00) charged by card with no tip, and closed. */
function closedOf90() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  const order = addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
  const checkId = order.checks[0]?.id ?? '';
  const paid = addPayment(order, { checkId, method: 'card', amount: 9000, tip: 0 }, ana(3), SHIFT);
  return closeIfPaid(paid, ana(4));
}

const checkOf = (order: ReturnType<typeof closedOf90>) => order.checks[0]?.id ?? '';
const tipOf = (
  order: ReturnType<typeof closedOf90>,
  more: Partial<TipAfterInput> = {},
): TipAfterInput => ({ checkId: checkOf(order), method: 'card', tip: 900, ...more });

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'no refusal';
}

describe('a tip added after the charge (#2043)', () => {
  it('adds one 0-amount payment with the tip and keeps the bill closed and paid', () => {
    const order = closedOf90();
    expect(order.status).toBe('closed');
    const after = addTipAfter(order, tipOf(order), ana(60), SHIFT);
    expect(after.status).toBe('closed');
    expect(after.payments).toHaveLength(2);
    expect(after.payments?.[0]).toEqual(order.payments?.[0]); // the charge is never rewritten
    const tip = after.payments?.[1];
    expect(tip).toMatchObject({
      check_id: checkOf(order),
      shift_id: SHIFT,
      method: 'card',
      amount: 0,
      tip: 900,
      tendered: null,
      change: null,
      created_by: id(300),
      device_id: id(900),
      reversal: null,
    });
    expect(tip !== undefined && isTipOnly(tip)).toBe(true);
    expect(after.totals).toMatchObject({ total: 9000, paid: 9000, due: 0, tip: 900 });
    expect(after.checks[0]?.totals).toMatchObject({ total: 9000, due: 0, tip: 900 });
  });

  it('cash: exactly the tip handed over, no change; at the table only for who collects there', () => {
    const order = closedOf90();
    const drawer = addTipAfter(order, tipOf(order, { method: 'cash' }), ana(60), SHIFT);
    expect(drawer.payments?.[1]).toMatchObject({ method: 'cash', tendered: 900, change: 0 });
    expect(drawer.payments?.[1]).not.toHaveProperty('at_table');
    const waiter = addTipAfter(
      order,
      tipOf(order, { method: 'cash', atTable: true }),
      ana(60),
      SHIFT,
    );
    expect(waiter.payments?.[1]).toMatchObject({ method: 'cash', at_table: true });
    // a card is never a waiter's cash, whatever is asked
    const card = addTipAfter(order, tipOf(order, { atTable: true }), ana(60), SHIFT);
    expect(card.payments?.[1]).not.toHaveProperty('at_table');
  });

  it('a card names its terminal when one is given', () => {
    const order = closedOf90();
    const after = addTipAfter(order, tipOf(order, { terminalId: id(77) }), ana(60), SHIFT);
    expect(after.payments?.[1]).toMatchObject({ terminal_id: id(77) });
  });

  it('refuses an open bill, a check not there, a tip not whole centavos and no shift', () => {
    const order = closedOf90();
    const open = { ...order, status: 'open' as const };
    expect(refusal(() => addTipAfter(open, tipOf(order), ana(60), SHIFT))).toBe('order_not_closed');
    expect(
      refusal(() => addTipAfter(order, tipOf(order, { checkId: id(999) }), ana(60), SHIFT)),
    ).toBe('check_not_found');
    for (const tip of [0, -100, 12.5, Number.NaN]) {
      expect(refusal(() => addTipAfter(order, tipOf(order, { tip }), ana(60), SHIFT))).toBe(
        'tip_invalid',
      );
    }
    expect(refusal(() => addTipAfter(order, tipOf(order), ana(60), ''))).toBe('no_open_shift_tip');
  });

  it('caps all the tips of the check at its total, the earlier ones counted', () => {
    const order = closedOf90();
    const big = { mayAllowBigTip: true };
    const once = addTipAfter(order, tipOf(order, { tip: 6000, ...big }), ana(60), SHIFT);
    expect(
      refusal(() => addTipAfter(once, tipOf(once, { tip: 3001, ...big }), ana(61), SHIFT)),
    ).toBe('tip_invalid');
    const full = addTipAfter(once, tipOf(once, { tip: 3000, ...big }), ana(61), SHIFT);
    expect(full.totals.tip).toBe(9000);
  });

  it('a tip over 30 % of the check needs a person who may discount', () => {
    const order = closedOf90();
    expect(isBigTipAfter(order, checkOf(order), 2700)).toBe(false); // exactly 30 %
    expect(isBigTipAfter(order, checkOf(order), 2701)).toBe(true);
    expect(refusal(() => addTipAfter(order, tipOf(order, { tip: 2701 }), ana(60), SHIFT))).toBe(
      'big_tip_after',
    );
    const allowed = addTipAfter(
      order,
      tipOf(order, { tip: 2701, mayAllowBigTip: true }),
      ana(60),
      SHIFT,
    );
    expect(allowed.totals.tip).toBe(2701);
    // the tips already on the check count toward the 30 %
    const some = addTipAfter(order, tipOf(order, { tip: 2000 }), ana(60), SHIFT);
    expect(refusal(() => addTipAfter(some, tipOf(some, { tip: 701 }), ana(61), SHIFT))).toBe(
      'big_tip_after',
    );
  });
});
