import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { addLine, type Actor, openOrder, PosError } from './orderDocs';
import { addPayment, type PaymentInput } from './paymentDocs';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);

/** A check of $90.00: a taco ($25.00) and a gringa ($65.00). */
function orderOf90() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  const one = addLine(empty, { item: PASTOR }, ana(1));
  return addLine(one, { item: GRINGA }, ana(2));
}

const checkOf = (order: ReturnType<typeof orderOf90>) => order.checks[0]?.id ?? '';
const cash = (order: ReturnType<typeof orderOf90>, more: Partial<PaymentInput>): PaymentInput => ({
  checkId: checkOf(order),
  method: 'cash',
  amount: 9000,
  tip: 0,
  tendered: 9000,
  ...more,
});

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'no refusal';
}

describe('a cash payment', () => {
  it('pays the check, keeps the tip apart and says the change', () => {
    const order = orderOf90();
    const paid = addPayment(
      order,
      cash(order, { amount: 9000, tip: 900, tendered: 10000 }),
      ana(10),
      SHIFT,
    );
    expect(paid.payments).toHaveLength(1);
    expect(paid.payments?.[0]).toMatchObject({
      check_id: checkOf(order),
      shift_id: SHIFT,
      method: 'cash',
      amount: 9000,
      tip: 900,
      tendered: 10000,
      change: 100,
      created_by: id(300),
      device_id: id(900),
    });
    expect(paid.totals).toMatchObject({ total: 9000, paid: 9000, due: 0, tip: 900 });
    expect(paid.checks[0]?.status).toBe('paid');
    // The sale is not changed by the payment, and the order stays open: closing is its own step.
    expect(paid.status).toBe('open');
  });

  it('gives the change of $500.00 on a $90.00 check', () => {
    const order = orderOf90();
    const paid = addPayment(order, cash(order, { amount: 9000, tendered: 50000 }), ana(10), SHIFT);
    expect(paid.payments?.[0]?.change).toBe(41000);
  });

  it('is refused when the cash handed over does not cover the amount and the tip', () => {
    const order = orderOf90();
    expect(
      refusal(() => addPayment(order, cash(order, { tip: 500, tendered: 9400 }), ana(10), SHIFT)),
    ).toBe('tendered_short');
  });

  it('needs the cash handed over', () => {
    const order = orderOf90();
    expect(
      refusal(() => addPayment(order, cash(order, { tendered: undefined }), ana(10), SHIFT)),
    ).toBe('tendered_short');
  });
});

describe('a card payment', () => {
  it('keeps the reference and has no change', () => {
    const order = orderOf90();
    const paid = addPayment(
      order,
      { checkId: checkOf(order), method: 'card', amount: 9000, tip: 1000, reference: ' 4242 ' },
      ana(10),
      SHIFT,
    );
    expect(paid.payments?.[0]).toMatchObject({ method: 'card', reference: '4242', tip: 1000 });
    expect(paid.payments?.[0]?.tendered ?? null).toBeNull();
    expect(paid.payments?.[0]?.change ?? null).toBeNull();
  });

  it('reads a blank reference as none', () => {
    const order = orderOf90();
    const paid = addPayment(
      order,
      { checkId: checkOf(order), method: 'card', amount: 9000, tip: 0, reference: '   ' },
      ana(10),
      SHIFT,
    );
    expect(paid.payments?.[0]?.reference ?? null).toBeNull();
  });
});

describe('several payments on one check', () => {
  it('a $90.00 check paid with $30.00 cash and $60.00 card closes with nothing due and the tip kept apart', () => {
    const order = orderOf90();
    const first = addPayment(order, cash(order, { amount: 3000, tendered: 3000 }), ana(10), SHIFT);
    expect(first.totals).toMatchObject({ paid: 3000, due: 6000 });
    expect(first.checks[0]?.status).toBe('open');
    const second = addPayment(
      first,
      { checkId: checkOf(order), method: 'card', amount: 6000, tip: 900, reference: '1234' },
      ana(11),
      SHIFT,
    );
    expect(second.totals).toMatchObject({ paid: 9000, due: 0, tip: 900, total: 9000 });
    expect(second.checks[0]?.status).toBe('paid');
    expect(second.payments).toHaveLength(2);
    expect(first.payments).toHaveLength(1);
  });

  it('refuses more than what is due, so the check is never over-paid', () => {
    const order = orderOf90();
    const first = addPayment(order, cash(order, { amount: 3000, tendered: 3000 }), ana(10), SHIFT);
    expect(
      refusal(() =>
        addPayment(first, cash(first, { amount: 6001, tendered: 6001 }), ana(11), SHIFT),
      ),
    ).toBe('over_due');
  });

  it('refuses a payment on a check that is already paid', () => {
    const order = orderOf90();
    const paid = addPayment(order, cash(order, {}), ana(10), SHIFT);
    expect(
      refusal(() => addPayment(paid, cash(paid, { amount: 100, tendered: 100 }), ana(11), SHIFT)),
    ).toBe('over_due');
  });
});

describe('what is refused', () => {
  const bad: [string, Partial<PaymentInput>, string][] = [
    ['an amount with centavos fractions', { amount: 10.5, tendered: 11 }, 'amount_invalid'],
    ['a zero amount', { amount: 0, tendered: 100 }, 'amount_invalid'],
    ['a negative amount', { amount: -100, tendered: 100 }, 'amount_invalid'],
    ['a tip that is not whole centavos', { tip: 0.5 }, 'tip_invalid'],
    ['a negative tip', { tip: -100 }, 'tip_invalid'],
    ['a check the order does not have', { checkId: id(999) }, 'check_not_found'],
  ];
  it.each(bad)('%s', (_name, patch, code) => {
    const order = orderOf90();
    expect(refusal(() => addPayment(order, cash(order, patch), ana(10), SHIFT))).toBe(code);
  });

  it('a payment on an order that is not open', () => {
    const order = { ...orderOf90(), status: 'closed' as const };
    expect(refusal(() => addPayment(order, cash(order, {}), ana(10), SHIFT))).toBe(
      'order_not_open',
    );
  });

  it('a reference too long for the contract', () => {
    const order = orderOf90();
    expect(
      refusal(() =>
        addPayment(
          order,
          {
            checkId: checkOf(order),
            method: 'card',
            amount: 9000,
            tip: 0,
            reference: 'x'.repeat(41),
          },
          ana(10),
          SHIFT,
        ),
      ),
    ).toBe('reference_invalid');
  });
});
