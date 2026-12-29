import { readFileSync } from 'node:fs';
import {
  centavos,
  type Centavos,
  decimal,
  type DecimalString,
  type Order,
  type OrderLine,
} from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  allocate,
  BIG_TIP_PCT,
  isBigTip,
  checkStatus,
  computeOrder,
  discountAmount,
  expectedCash,
  lineGross,
  MONEY_LIMITS,
  MoneyError,
  roundHalfUp,
  splitEvenly,
  taxIncluded,
  tipSuggestions,
  totalsMatch,
} from './index';
import {
  amountOff,
  check,
  courtesy,
  line,
  modifier,
  noTotals,
  order,
  pay,
  percentOff,
} from './testing/build';

const MAX = Number.MAX_SAFE_INTEGER;

/** The few numbers of a computed order that the cases below work out by hand. */
function numbers(computed: Order) {
  const bySeq = [...computed.checks].sort((a, b) => a.seq - b.seq);
  return {
    ...computed.totals,
    lines: (computed.lines ?? []).map((each) => each.amounts),
    checkTotals: bySeq.map((each) => each.totals.total),
    checkTaxes: bySeq.map((each) => each.totals.tax),
    statuses: bySeq.map((each) => each.status),
  };
}

function compute(...args: Parameters<typeof order>) {
  return numbers(computeOrder(order(...args)));
}

function threeChecks() {
  return [check(1, [1, 3]), check(2, [2, 3]), check(3, [3, 3])];
}

describe('the functions of money.py', () => {
  it('rounds half up, away from zero', () => {
    expect(roundHalfUp(decimal('2.5'))).toBe(3);
    expect(roundHalfUp(decimal('2.4999999999999999999999999'))).toBe(2);
    expect(roundHalfUp(decimal('0.5'))).toBe(1);
    expect(roundHalfUp(decimal('-2.5'))).toBe(-3);
    expect(roundHalfUp(decimal('-0.4'))).toBe(0);
    expect(roundHalfUp(decimal('9007199254740990.5'))).toBe(MAX);
    expect(() => roundHalfUp(decimal('9007199254740991.5'))).toThrow(MoneyError);
  });

  it('splits evenly and gives the first parts the leftover', () => {
    expect(splitEvenly(centavos(100000), 3)).toEqual([33334, 33333, 33333]);
    expect(splitEvenly(centavos(0), 4)).toEqual([0, 0, 0, 0]);
    expect(splitEvenly(centavos(7), 1)).toEqual([7]);
    expect(() => splitEvenly(centavos(7), 0)).toThrow(MoneyError);
    expect(() => splitEvenly(centavos(-1), 2)).toThrow(MoneyError);
  });

  it('allocates in proportion and exactly', () => {
    const shares = (total: number, weights: number[]) =>
      allocate(centavos(total), weights.map(centavos));
    expect(shares(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(shares(100, [3, 1])).toEqual([75, 25]);
    expect(shares(0, [5, 5])).toEqual([0, 0]);
    expect(shares(0, [])).toEqual([]);
    expect(() => shares(10, [0, 0])).toThrow(MoneyError);
    expect(() => shares(-1, [1])).toThrow(MoneyError);
    // total x weight is far beyond 2^53: the shares are still exact
    expect(shares(MAX, [MAX, 1, 1])).toEqual([MAX - 2, 1, 1]);
  });

  it('finds the tax inside a price', () => {
    expect(taxIncluded(centavos(11600), decimal('0.16'))).toBe(1600);
    expect(taxIncluded(centavos(100), decimal('0'))).toBe(0);
    expect(taxIncluded(centavos(1), decimal('0.16'))).toBe(0);
    expect(taxIncluded(centavos(MAX), decimal('0.16'))).toBe(1242372310998757);
  });

  it('computes the gross of a line once, with its modifiers', () => {
    expect(lineGross(line(1, 3500, '1', { mods: [500, 1500] }))).toBe(5500);
    expect(lineGross(line(1, 42000, '0.350'))).toBe(14700);
    expect(lineGross(line(1, 20, '0.125'))).toBe(3); // 2.5 centavos
    const twoOfEach: OrderLine = { ...line(1, 1000, '3'), modifiers: [modifier(1, 250, 2)] };
    expect(lineGross(twoOfEach)).toBe(4500); // 3 x (10.00 + 2 x 2.50)
    const cheaper: OrderLine = { ...line(1, 1000), modifiers: [modifier(1, -1500)] };
    expect(lineGross(cheaper)).toBe(0); // never below 0
  });

  it('applies a discount to a base', () => {
    expect(discountAmount(centavos(3333), percentOff('10'))).toBe(333);
    expect(discountAmount(centavos(3000), amountOff(5000))).toBe(3000);
    expect(discountAmount(centavos(5500), courtesy())).toBe(5500);
    expect(discountAmount(centavos(5500), null)).toBe(0);
    expect(discountAmount(centavos(5500), undefined)).toBe(0);
    expect(discountAmount(centavos(0), courtesy())).toBe(0);
    expect(discountAmount(centavos(-100), percentOff('50'))).toBe(0);
  });

  it('says a check is paid when it has a payment and nothing is due', () => {
    const two = [check(1), check(2)];
    const lines = [line(1, 1000), line(2, 500, '1', { check: 2 })];
    const statuses = (...payments: ReturnType<typeof pay>[]) =>
      compute(lines, { checks: two, split: 'by_item', payments }).statuses;

    expect(statuses()).toEqual(['open', 'open']);
    expect(statuses(pay(1, 1, 'card', 999))).toEqual(['open', 'open']);
    expect(statuses(pay(1, 1, 'card', 1000))).toEqual(['paid', 'open']);
    expect(statuses(pay(1, 1, 'card', 600), pay(2, 1, 'cash', 400))).toEqual(['paid', 'open']);
    expect(statuses(pay(1, 1, 'card', 1000), pay(2, 2, 'card', 700))).toEqual(['paid', 'paid']);
    expect(statuses(pay(1, 1, 'card', 1000, { reversed: true }))).toEqual(['open', 'open']);
    // what the document said before does not matter: the status is computed
    const claimed = two.map((each) => ({ ...each, status: 'paid' as const }));
    expect(compute(lines, { checks: claimed }).statuses).toEqual(['open', 'open']);
    expect(checkStatus({ ...noTotals(), paid: centavos(1) })).toBe('paid');
    expect(checkStatus(noTotals())).toBe('open');
  });

  it('notices a wrong amount, and does not report a stale status', () => {
    const good = computeOrder(order([line(1, 2800, '2')]));
    expect(totalsMatch(good)).toBe(true);
    expect(totalsMatch({ ...good, totals: { ...good.totals, total: centavos(1) } })).toBe(false);
    const [first] = good.lines ?? [];
    if (!first) throw new Error('the order has a line');
    const wrongLine = { ...first, amounts: { ...first.amounts, tax: centavos(771) } };
    expect(totalsMatch({ ...good, lines: [wrongLine] })).toBe(false);
    const wrongCheck = good.checks.map((each) => ({ ...each, totals: noTotals() }));
    expect(totalsMatch({ ...good, checks: wrongCheck })).toBe(false);
    const stale = good.checks.map((each) => ({ ...each, status: 'paid' as const }));
    expect(totalsMatch({ ...good, checks: stale })).toBe(true);
  });

  it('expects the cash of a shift', () => {
    // float 1,500 + cash sales 583.34 + cash in 0 - cash out 3,500 + the 3,150 correction
    expect(
      expectedCash({
        openingFloat: centavos(150000),
        cashPayments: centavos(58334),
        cashIn: centavos(0),
        cashOut: centavos(350000),
        withdrawals: centavos(0),
        corrections: centavos(315000),
      }),
    ).toBe(173334);
    const drawer = {
      openingFloat: centavos(100000),
      cashPayments: centavos(43000),
      cashIn: centavos(5000),
      cashOut: centavos(12000),
      withdrawals: centavos(30000),
    };
    expect(expectedCash(drawer)).toBe(106000);
    expect(() => expectedCash({ ...drawer, cashIn: centavos(MAX) })).toThrow(MoneyError);
  });

  it('returns a new order and leaves the one it was given alone', () => {
    const before = order([line(1, 2800, '2', { discount: percentOff('10') }), line(2, 5500)], {
      discount: amountOff(100),
      payments: [pay(1, 1, 'cash', 1000, { tendered: 2000 })],
    });
    const snapshot = structuredClone(before);
    const after = computeOrder(deepFreeze(before));
    expect(before).toEqual(snapshot);
    expect(after).not.toBe(before);
    expect(after.totals.total).toBe(10440);
    expect(computeOrder(after)).toEqual(after); // computing twice changes nothing
  });
});

describe('gross and suggested tips', () => {
  it('the gross of an order and of each check is its total plus its discount', () => {
    const lines = [
      line(1, 10000, '1', { discount: percentOff('50') }),
      line(2, 5000, '1', { check: 2 }),
      line(3, 9900, '1', { check: 2, void: true }),
    ];
    const got = computeOrder(
      order(lines, {
        checks: [check(1), check(2)],
        split: 'by_item',
        discount: amountOff(1000),
      }),
    );
    expect(got.totals).toMatchObject({ gross: 15000, discount: 6000, total: 9000 });
    expect(got.checks.map((each) => each.totals.gross)).toEqual([10000, 5000]);
    for (const totals of [got.totals, ...got.checks.map((each) => each.totals)]) {
      expect(totals.gross).toBe(totals.total + totals.discount);
    }
    const wrong = { ...got, totals: { ...got.totals, gross: centavos(1) } };
    expect(totalsMatch(wrong)).toBe(false);
  });

  it('suggests a tip for each percent, on the total, rounded half up', () => {
    const tips = (total: number, ...percents: string[]) =>
      tipSuggestions(centavos(total), percents.map(decimal)).map((each) => each.amount);
    expect(tipSuggestions(centavos(58000), [decimal('10'), decimal('15')])).toEqual([
      { percent: '10', amount: 5800 },
      { percent: '15', amount: 8700 },
    ]);
    expect(tips(3333, '10', '12.5')).toEqual([333, 417]); // 333.3 and 416.625
    expect(tips(5, '10')).toEqual([1]); // half a centavo rounds up
    expect(tips(4, '10')).toEqual([0]);
    expect(tips(0, '15')).toEqual([0]);
    expect(tips(100)).toEqual([]);
    expect(tips(100, '0', '100')).toEqual([0, 100]);
    expect(() => tips(-1, '10')).toThrow(MoneyError);
    expect(() => tips(100, '-1')).toThrow(MoneyError);
    expect(() => tips(MAX, '101')).toThrow(MoneyError);
    expect(() => tips(100, '10.00001')).toThrow(MoneyError);
    expect(() => tipSuggestions(1.5 as Centavos, [decimal('10')])).toThrow(MoneyError);
  });
});

describe('a big tip (#858, same cases as test_money.py)', () => {
  const big = (tips: number, total: number) => isBigTip(centavos(tips), centavos(total));

  it('is more than 30 % of the check, with no rounding', () => {
    expect(BIG_TIP_PCT).toBe(30);
    expect([big(3000, 10000), big(3001, 10000)]).toEqual([false, true]);
    expect([big(0, 0), big(1, 0), big(0, 10000)]).toEqual([false, true, false]);
    expect([big(99, 333), big(100, 333)]).toEqual([false, true]);
    expect(big(MAX, MAX)).toBe(true);
  });

  it('refuses what is not whole centavos', () => {
    expect(() => isBigTip(1.5 as Centavos, centavos(100))).toThrow(MoneyError);
    expect(() => isBigTip(centavos(1), -1 as Centavos)).toThrow(MoneyError);
  });
});

describe('edge cases', () => {
  it('a line with price zero costs nothing and takes no share of a discount', () => {
    const got = compute([line(1, 0, '3'), line(2, 2800)], { discount: amountOff(100) });
    expect(got.lines[0]).toEqual({ gross: 0, discount: 0, net: 0, tax: 0 });
    expect(got.lines[1]).toEqual({ gross: 2800, discount: 100, net: 2700, tax: 372 });
    expect(got).toMatchObject({ total: 2700, discount: 100, tax: 372, subtotal: 2328 });
    // nothing but free lines, and a discount with nothing to come off
    const free = compute([line(1, 0), line(2, 0, '0.5')], { discount: percentOff('50') });
    expect(free).toMatchObject({ total: 0, discount: 0, tax: 0, due: 0, statuses: ['open'] });
  });

  it('a courtesy line is free, stays on the order and shows as a discount', () => {
    const got = compute([line(1, 5500, '1', { discount: courtesy() }), line(2, 2800)]);
    expect(got.lines[0]).toEqual({ gross: 5500, discount: 5500, net: 0, tax: 0 });
    expect(got).toMatchObject({ total: 2800, discount: 5500, tax: 386 });
    // a whole order on the house is not a paid check: nothing was paid
    const onTheHouse = compute([line(1, 5500), line(2, 2800)], { discount: courtesy() });
    expect(onTheHouse).toMatchObject({ total: 0, discount: 8300, tax: 0, statuses: ['open'] });
  });

  it('a 100% discount leaves nothing, on a line and on the order', () => {
    const onLine = compute([line(1, 3333, '1', { discount: percentOff('100') }), line(2, 1000)]);
    expect(onLine.lines[0]).toEqual({ gross: 3333, discount: 3333, net: 0, tax: 0 });
    expect(onLine).toMatchObject({ total: 1000, discount: 3333 });
    const onOrder = compute([line(1, 3333), line(2, 1000), line(3, 1)], {
      discount: percentOff('100.0000'),
    });
    expect(onOrder.lines.map((each) => each.discount)).toEqual([3333, 1000, 1]);
    expect(onOrder).toMatchObject({ total: 0, discount: 4334, tax: 0, subtotal: 0 });
  });

  it('a discount larger than the line takes only the line', () => {
    const got = compute([line(1, 3000, '1', { discount: amountOff(5000) }), line(2, 1000)]);
    expect(got.lines[0]).toEqual({ gross: 3000, discount: 3000, net: 0, tax: 0 });
    expect(got).toMatchObject({ total: 1000, discount: 3000 });
    // and one larger than the order takes only the order: 30.00 + 10.00 off, never negative
    const whole = compute([line(1, 3000), line(2, 1000)], { discount: amountOff(999999) });
    expect(whole.lines.map((each) => each.discount)).toEqual([3000, 1000]);
    expect(whole).toMatchObject({ total: 0, discount: 4000, due: 0 });
  });

  it('a quantity of 0.001 rounds half up, once', () => {
    // 0.001 x $420.00 = 42 centavos; the IVA inside 42 is 42 - round(36.2) = 6
    expect(compute([line(1, 42000, '0.001')])).toMatchObject({ total: 42, tax: 6, subtotal: 36 });
    expect(compute([line(1, 499, '0.001')]).total).toBe(0); // 0.499 centavos
    expect(compute([line(1, 500, '0.001')]).total).toBe(1); // 0.5 centavos
    expect(compute([line(1, 1499, '0.001')]).total).toBe(1); // 1.499 centavos
    expect(compute([line(1, 500000, '0.000001')]).total).toBe(1); // the smallest quantity
  });

  it('a very large order adds up: 1,000 lines with a discount on the order', () => {
    const lines = Array.from({ length: 1000 }, (_, n) => line(n, 2800, '2'));
    const got = compute(lines, { discount: percentOff('10') });
    // each line: 56.00 - 5.60 = 50.40, and the IVA inside is 50.40 - 43.45 = 6.95
    expect(got.lines.every((each) => each.net === 5040 && each.tax === 695)).toBe(true);
    expect(got).toMatchObject({
      total: 5_040_000,
      discount: 560_000,
      tax: 695_000,
      subtotal: 4_345_000,
    });
  });

  it('amounts up to 2^53 - 1 centavos are exact, and the next centavo is refused', () => {
    // the largest quantity: 999999999999.999999 x $90.07 is 9006999999999999.990993 centavos
    expect(lineGross(line(1, 9007, '999999999999.999999'))).toBe(9007000000000000);
    const largest = compute([line(1, MAX)]);
    expect(largest).toMatchObject({ total: MAX, tax: 1242372310998757, due: MAX });
    // #975: lines that sum past the cap stop at it ("at least that much"), like the server.
    expect(compute([line(1, MAX), line(2, 1)])).toMatchObject({ total: MAX, due: MAX });
    expect(() => compute([line(1, MAX, '1.000001')])).toThrow(MoneyError);
    // Two lines whose gross is the largest amount, less one centavo, at half price. The odd
    // centavo of the discount goes to the first line.
    const half = (MAX - 1) / 2;
    const halved = compute([line(1, half), line(2, half)], { discount: percentOff('50') });
    expect(halved.lines.map((each) => each.discount)).toEqual([2251799813685248, 2251799813685247]);
    expect(halved.lines.map((each) => each.net)).toEqual([2251799813685247, 2251799813685248]);
    expect(halved).toMatchObject({ gross: MAX - 1, total: half, discount: half });
    // The gross of an order is an amount of the contract too: two lines that do not fit
    // together stop at the cap (#975), whatever the discount leaves of them.
    const past = compute([line(1, MAX), line(2, MAX)], { discount: percentOff('50') });
    expect(past).toMatchObject({ gross: MAX, total: MAX, discount: MAX });
  });

  it('an order whose every line is voided owes nothing and keeps each gross', () => {
    const lines = [line(1, 2800, '2', { void: true }), line(2, 5500, '1', { void: true })];
    const got = compute(lines, { discount: percentOff('10') });
    expect(got.lines).toEqual([
      { gross: 5600, discount: 0, net: 0, tax: 0 },
      { gross: 5500, discount: 0, net: 0, tax: 0 },
    ]);
    expect(got).toMatchObject({ total: 0, discount: 0, tax: 0, due: 0, statuses: ['open'] });
    const split = compute(lines, { checks: threeChecks(), split: 'equal' });
    expect(split.checkTotals).toEqual([0, 0, 0]);
    // a payment taken before the voids: the check is paid, and 50.00 is owed back
    const paid = compute(lines, { payments: [pay(1, 1, 'card', 5000)] });
    expect(paid).toMatchObject({ total: 0, paid: 5000, due: -5000, statuses: ['paid'] });
  });

  it('a split with more parts than centavos gives the first checks one centavo each', () => {
    expect(splitEvenly(centavos(2), 5)).toEqual([1, 1, 0, 0, 0]);
    // 3 centavos at a rate of 1 (100 %): the tax inside is 3 - round(1.5) = 1
    const five = [1, 2, 3, 4, 5].map((n) => check(n, [n, 5]));
    const got = computeOrder(
      order([line(1, 3, '1', { rate: '1' })], { checks: five, split: 'equal' }),
    );
    expect(got.checks.map((each) => each.totals.total)).toEqual([1, 1, 1, 0, 0]);
    expect(got.checks.map((each) => each.totals.tax)).toEqual([1, 0, 0, 0, 0]);
    expect(got.checks.map((each) => each.totals.subtotal)).toEqual([0, 1, 1, 0, 0]);
    expect(got.totals).toMatchObject({ total: 3, tax: 1, subtotal: 2 });
  });

  it('the leftover centavos follow seq, not the order of the checks in the document', () => {
    const got = computeOrder(
      order([line(1, 100000)], { checks: threeChecks().reverse(), split: 'equal' }),
    );
    expect(got.checks.map((each) => [each.seq, each.totals.total])).toEqual([
      [3, 33333],
      [2, 33333],
      [1, 33334],
    ]);
  });

  it('a tip on a reversed payment is not a tip', () => {
    const reversed = pay(1, 1, 'card', 58000, { tip: 5800, reversed: true });
    const got = compute([line(1, 58000)], { payments: [reversed] });
    expect(got).toMatchObject({ total: 58000, paid: 0, tip: 0, due: 58000, statuses: ['open'] });
    // paid again in cash with a smaller tip: only the live payment counts
    const again = pay(2, 1, 'cash', 58000, { tip: 2000, tendered: 60000 });
    const settled = compute([line(1, 58000)], { payments: [reversed, again] });
    expect(settled).toMatchObject({ paid: 58000, tip: 2000, due: 0, statuses: ['paid'] });
  });

  it('a tip is never part of paid, and each check keeps its own', () => {
    const got = computeOrder(
      order([line(1, 10000), line(2, 5000, '1', { check: 2 })], {
        checks: [check(1), check(2)],
        split: 'by_item',
        payments: [pay(1, 1, 'card', 10000, { tip: 1500 }), pay(2, 2, 'cash', 5000, { tip: 500 })],
      }),
    );
    expect(got.checks.map((each) => [each.totals.paid, each.totals.tip])).toEqual([
      [10000, 1500],
      [5000, 500],
    ]);
    expect(got.totals).toMatchObject({ total: 15000, paid: 15000, tip: 2000, due: 0 });
  });
});

describe('what is refused instead of rounded', () => {
  const withLine = (patch: Partial<Record<keyof OrderLine, unknown>>) => () =>
    computeOrder(order([{ ...line(1, 2800), ...patch } as OrderLine]));

  it('states its limits', () => {
    expect(MONEY_LIMITS).toEqual({
      maxCentavos: 9007199254740991,
      maxCount: 9999,
      qty: { wholeDigits: 12, decimals: 6 },
      percent: { wholeDigits: 3, decimals: 4 },
      rate: { wholeDigits: 1, decimals: 4 },
    });
  });

  it('a quantity with more than 6 decimals, or more than 12 digits before the point', () => {
    expect(withLine({ qty: '0.0000001' })).toThrow(/at most 12 digits .* 6 decimals/);
    expect(withLine({ qty: '1000000000000' })).toThrow(MoneyError);
    expect(withLine({ qty: '999999999999.999999', price: 1 })).not.toThrow();
    // zeros that change nothing are not counted, as on the server
    expect(withLine({ qty: '0001.5000000000' })).not.toThrow();
  });

  it('a quantity that is zero, negative, or not a plain decimal string', () => {
    for (const qty of ['0', '0.000', '-1', '1e3', '1.', '.5', '+1', ' 1', '1\n', '1,5', '']) {
      expect(withLine({ qty }), JSON.stringify(qty)).toThrow(MoneyError);
    }
  });

  it('a number where a decimal string belongs, because it has been through a float', () => {
    expect(withLine({ qty: 1.5 })).toThrow(/not a plain decimal string/);
    expect(withLine({ qty: 2 })).toThrow(MoneyError);
    expect(withLine({ tax_rate: 0.16 })).toThrow(MoneyError);
    expect(() => taxIncluded(centavos(100), 0.16 as unknown as DecimalString)).toThrow(MoneyError);
  });

  it('centavos that are not a whole number a JavaScript number carries exactly', () => {
    expect(withLine({ price: 28.5 })).toThrow(/not a whole number/);
    expect(withLine({ price: MAX + 1 })).toThrow(MoneyError);
    expect(withLine({ price: Number.NaN })).toThrow(MoneyError);
    expect(withLine({ price: '2800' })).toThrow(MoneyError);
    expect(withLine({ price: -1 })).toThrow(MoneyError);
    expect(() => splitEvenly(0.5 as Centavos, 2)).toThrow(MoneyError);
    expect(() => splitEvenly(centavos(10), 2.5)).toThrow(MoneyError);
  });

  it('a percentage outside 0 to 100, or with more than 4 decimals', () => {
    for (const percent of ['0', '100.0001', '-5', '1000', '0.00001']) {
      const discount = { ...percentOff('10'), percent };
      expect(withLine({ discount }), percent).toThrow(MoneyError);
    }
    expect(withLine({ discount: percentOff('0.0001') })).not.toThrow();
  });

  it('a discount whose value does not match its kind', () => {
    expect(withLine({ discount: { ...courtesy(), percent: '10' } })).toThrow(MoneyError);
    expect(withLine({ discount: { ...percentOff('10'), amount: 100 } })).toThrow(MoneyError);
    expect(withLine({ discount: { ...amountOff(100), amount: 0 } })).toThrow(MoneyError);
    expect(withLine({ discount: { ...courtesy(), kind: 'amount' } })).toThrow(MoneyError);
  });

  it('a tax rate with more than 4 decimals, or of 10 or more', () => {
    expect(withLine({ tax_rate: '0.16001' })).toThrow(MoneyError);
    expect(withLine({ tax_rate: '10' })).toThrow(MoneyError);
    expect(withLine({ tax_rate: '9.9999' })).not.toThrow();
  });

  it('a negative tax rate, however small the line', () => {
    for (const rate of ['-0.0001', '-0.1', '-1', '-9.9999']) {
      expect(withLine({ tax_rate: rate }), rate).toThrow(/tax_rate cannot be negative/);
      expect(withLine({ tax_rate: rate, price: 4 }), rate).toThrow(MoneyError);
      expect(() => taxIncluded(centavos(100), decimal(rate))).toThrow(/rate cannot be negative/);
    }
    expect(withLine({ tax_rate: '0' })).not.toThrow();
    expect(withLine({ tax_rate: '-0' })).not.toThrow(); // zero, written oddly
  });

  it('a modifier taken zero times, a fraction of a time, or more than 9,999 times', () => {
    expect(withLine({ modifiers: [modifier(1, 500, 0)] })).toThrow(MoneyError);
    expect(withLine({ modifiers: [modifier(1, 500, 1.5)] })).toThrow(MoneyError);
    expect(withLine({ modifiers: [modifier(1, 5, 10_000)] })).toThrow(/from 1 to 9999/);
    expect(lineGross({ ...line(1, 100, '2'), modifiers: [modifier(1, 5, 9999)] })).toBe(100190);
  });

  it('a check whose number is not 1 to 9,999', () => {
    const numbered = (seq: number) => () =>
      computeOrder(order([line(1, 2800)], { checks: [{ ...check(1), seq }] }));
    for (const seq of [0, -1, 10_000, 1.5, MAX])
      expect(numbered(seq), String(seq)).toThrow(MoneyError);
    expect(numbered(9999)).not.toThrow();
  });

  it('a unit price that, with its modifiers, is beyond 2^53 - 1 centavos either way', () => {
    const priced = (price: number, ...mods: ReturnType<typeof modifier>[]) =>
      withLine({ price, modifiers: mods });
    expect(priced(MAX, modifier(1, 1))).toThrow(/must stay within 2\^53 - 1/);
    expect(priced(0, modifier(1, -MAX, 2))).toThrow(MoneyError);
    expect(priced(0, modifier(1, -MAX), modifier(2, -1))).toThrow(MoneyError);
    // the line that used to run the server's arithmetic out of digits
    expect(priced(0, { ...modifier(1, -MAX), qty: 1_110_223_024_626 })).toThrow(MoneyError);
    // at the limit itself, with the largest quantity there is: a gross of 0, or refused as
    // an amount (not as a unit price) when it is above zero
    const widest = line(1, 0, '999999999999.999999');
    expect(lineGross({ ...widest, modifiers: [modifier(1, -MAX)] })).toBe(0);
    expect(() => lineGross({ ...widest, price: centavos(MAX) })).toThrow(/gross would be/);
    expect(lineGross({ ...line(1, MAX, '0.000001') })).toBe(9007199255); // 9007199254.74
  });

  it('null where a field may only be left out', () => {
    expect(withLine({ modifiers: [{ ...modifier(1, 500), qty: null }] })).toThrow(MoneyError);
    expect(withLine({ modifiers: [{ ...modifier(1, 500), price_delta: null }] })).toThrow(
      MoneyError,
    );
    expect(withLine({ modifiers: null })).toThrow(/must be a list/);
    const partly = (patch: object) => () =>
      computeOrder({ ...order([line(1, 2800)], { payments: [pay(1, 1, 'card', 100)] }), ...patch });
    expect(partly({ lines: null })).toThrow(/must be a list/);
    expect(partly({ payments: null })).toThrow(/must be a list/);
    expect(partly({ split_mode: null })).toThrow(/unknown split_mode/);
    expect(partly({ split_mode: 'half' })).toThrow(/unknown split_mode/);
    expect(partly({})).not.toThrow();
  });

  it('a line or a payment that points at a check the order does not have', () => {
    expect(() => computeOrder(order([line(1, 2800, '1', { check: 2 })]))).toThrow(
      /not in the order/,
    );
    expect(() =>
      computeOrder(order([line(1, 2800)], { payments: [pay(1, 2, 'cash', 2800)] })),
    ).toThrow(/not in the order/);
  });

  it('the same id twice, or two checks with one seq', () => {
    expect(() => computeOrder(order([line(1, 2800), line(1, 2800)]))).toThrow(/same line id/);
    expect(() => computeOrder(order([], { checks: [check(1), check(1)] }))).toThrow(
      /same check id/,
    );
    const sameSeq = [check(1), { ...check(2), seq: 1 }];
    expect(() => computeOrder(order([], { checks: sameSeq }))).toThrow(/same check seq/);
    const twice = [pay(1, 1, 'cash', 100), pay(1, 1, 'cash', 100)];
    expect(() => computeOrder(order([line(1, 2800)], { payments: twice }))).toThrow(/payment id/);
    expect(() => computeOrder(order([], { checks: [] }))).toThrow(/at least one check/);
  });

  it('a payment of nothing, a negative tip, or cash that does not add up', () => {
    const paidWith = (patch: object) => () =>
      computeOrder(
        order([line(1, 2800)], { payments: [{ ...pay(1, 1, 'cash', 2800), ...patch }] }),
      );
    expect(paidWith({ amount: 0 })).toThrow(MoneyError);
    expect(paidWith({ tip: -1 })).toThrow(MoneyError);
    // rule 13: tendered = amount + tip + change
    expect(paidWith({ tendered: 5000, change: 2000 })).toThrow(/tendered must equal/);
    expect(paidWith({ tendered: 5000, change: 2200 })).not.toThrow();
    expect(paidWith({ tendered: 2800 })).not.toThrow();
    expect(paidWith({ tip: null })).toThrow(MoneyError);
  });

  it('TM-2043: a tip-only payment adds its tip and nothing to what was paid', () => {
    const tipAfter = { ...pay(9, 1, 'card', 2800), amount: 0, tip: 420 };
    const done = computeOrder(
      order([line(1, 2800)], { payments: [pay(1, 1, 'card', 2800), tipAfter] }),
    );
    expect(done.totals.paid).toBe(2800);
    expect(done.totals.tip).toBe(420);
    expect(done.totals.due).toBe(0);
    // cash: what was handed over is the tip and its change
    const cash = { ...pay(9, 1, 'cash', 2800), amount: 0, tip: 420, tendered: 500, change: 80 };
    expect(() =>
      computeOrder(order([line(1, 2800)], { payments: [pay(1, 1, 'card', 2800), cash] })),
    ).not.toThrow();
  });
});

describe('the engine itself', () => {
  const engine = ['exact.ts', 'money.ts'].map((file) => ({
    file,
    // Without comments: they say "2.5" and "divides", the code must not.
    code: readFileSync(new URL(file, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, ''),
  }));

  it.each(engine)(
    '$file has no float: no decimal literal, no Math, no parsing to a number',
    ({ code }) => {
      expect(code).not.toMatch(/\d\.\d|\de[+-]?\d/i);
      expect(code).not.toMatch(/\bMath\b|parseFloat|parseInt|toFixed|toPrecision|Number\.parse/);
    },
  );

  it.each(engine)('$file imports only types, so the package brings no code with it', ({ code }) => {
    const imports = [...code.matchAll(/^import (type )?[^;]*? from '([^']+)';/gm)];
    for (const [, typeOnly, from] of imports) {
      expect(typeOnly !== undefined || from === './exact', from).toBe(true);
    }
  });
});

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}
