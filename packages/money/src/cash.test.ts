import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  cappedSum,
  cashDifference,
  changeDue,
  countedCash,
  expectedCash,
  MoneyError,
  negateCentavos,
  sumCentavos,
} from './index';

const MAX = Number.MAX_SAFE_INTEGER;

describe('the sums of a cash drawer', () => {
  it('adds amounts exactly, and nothing gives 0', () => {
    expect(sumCentavos([])).toBe(0);
    expect(sumCentavos([centavos(6500), centavos(500), centavos(-200)])).toBe(6800);
    expect(sumCentavos(new Set([centavos(1), centavos(2)]))).toBe(3);
    expect(() => sumCentavos([centavos(MAX), centavos(1)])).toThrow(MoneyError);
    expect(() => sumCentavos([65.5 as never])).toThrow(MoneyError);
  });

  it('#970: a capped sum stops at the limit, above and below, and never throws for a sum', () => {
    expect(cappedSum([])).toBe(0);
    expect(cappedSum([centavos(6500), centavos(-200)])).toBe(6300);
    expect(cappedSum([centavos(MAX - 10), centavos(MAX - 10)])).toBe(MAX);
    expect(cappedSum([centavos(-(MAX - 10)), centavos(-(MAX - 10))])).toBe(-MAX);
    expect(cappedSum([centavos(MAX), centavos(MAX), centavos(-MAX)])).toBe(MAX);
    expect(() => cappedSum([65.5 as never])).toThrow(MoneyError);
  });

  it('works out the change: what was handed over, less the amount and the tip', () => {
    // A $65.00 check and a $5.00 tip paid with a $100 bill.
    expect(
      changeDue({ tendered: centavos(10000), amount: centavos(6500), tip: centavos(500) }),
    ).toBe(3000);
    expect(changeDue({ tendered: centavos(6500), amount: centavos(6500) })).toBe(0);
    expect(() => changeDue({ tendered: centavos(6000), amount: centavos(6500) })).toThrow(
      MoneyError,
    );
    expect(() =>
      changeDue({ tendered: centavos(6500), amount: centavos(6500), tip: centavos(1) }),
    ).toThrow(MoneyError);
    expect(() => changeDue({ tendered: centavos(100), amount: centavos(0) })).toThrow(MoneyError);
  });

  it('counts the drawer by denomination', () => {
    expect(
      countedCash([
        { denomination: centavos(50000), count: 2 },
        { denomination: centavos(2000), count: 7 },
        { denomination: centavos(50), count: 3 },
        { denomination: centavos(100000), count: 0 },
      ]),
    ).toBe(114150);
    expect(countedCash([])).toBe(0);
    expect(() => countedCash([{ denomination: centavos(50000), count: -1 }])).toThrow(MoneyError);
    expect(() => countedCash([{ denomination: centavos(50000), count: 1.5 }])).toThrow(MoneyError);
    expect(() => countedCash([{ denomination: centavos(MAX), count: 2 }])).toThrow(MoneyError);
  });

  it('#1028: negates an amount exactly, never to -0, and refuses one that is not whole', () => {
    expect(negateCentavos(centavos(500))).toBe(-500);
    expect(negateCentavos(centavos(-500))).toBe(500);
    expect(Object.is(negateCentavos(centavos(0)), 0)).toBe(true);
    expect(() => negateCentavos(65.5 as never)).toThrow(MoneyError);
    expect(() => negateCentavos((MAX + 1) as never)).toThrow(MoneyError);
  });

  it('says what is missing or left over: counted less expected', () => {
    expect(cashDifference(centavos(111000), centavos(112000))).toBe(-1000);
    expect(cashDifference(centavos(112500), centavos(112000))).toBe(500);
    // The expected cash can be below zero (more went out than came in); the count cannot.
    expect(cashDifference(centavos(0), centavos(-300))).toBe(300);
    expect(() => cashDifference(centavos(-1), centavos(0))).toThrow(MoneyError);
  });

  it('closes a shift to the centavo, from its parts', () => {
    const cashPayments = sumCentavos([centavos(6500), centavos(500), centavos(6500)]);
    const expected = expectedCash({
      openingFloat: centavos(150000),
      cashPayments,
      cashIn: centavos(2000),
      cashOut: centavos(35000),
      withdrawals: centavos(50000),
      corrections: centavos(31500),
    });
    expect(expected).toBe(112000);
    const counted = countedCash([
      { denomination: centavos(50000), count: 2 },
      { denomination: centavos(10000), count: 1 },
      { denomination: centavos(1000), count: 1 },
    ]);
    expect(cashDifference(counted, expected)).toBe(-1000);
  });
});
