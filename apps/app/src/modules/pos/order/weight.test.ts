import { decimal, type MenuItem, type Order, type OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  estimateCentavos,
  inputOf,
  isWeightLine,
  kilosText,
  parseKilos,
  pieces,
  seatChoices,
  steppable,
  ticketRows,
  unsentByItem,
} from './lines';

const line = (extra: Record<string, unknown>) =>
  ({ id: 'l', menu_item_id: 'm', name: 'x', qty: '1', price: 5000, ...extra }) as OrderLine;

describe('typing a weight', () => {
  it.each([
    ['0.35', '0.35'],
    ['0,35', '0.35'],
    [' 2 ', '2'],
    ['1.250', '1.250'],
    ['.5', '0.5'],
  ])('reads %j as %j', (typed, kilos) => {
    expect(parseKilos(typed)).toBe(kilos);
  });

  it.each(['', 'abc', '1e2', '-1', '0.3501', '1.2.3', '1,000.5', '0', '0.000', '1000.001'])(
    'does not read %j',
    (typed) => {
      expect(parseKilos(typed)).toBeNull();
    },
  );
});

describe('a weight line', () => {
  it('is told from a count by its decimals', () => {
    expect(isWeightLine(line({ qty: '2.000' }))).toBe(true);
    expect(isWeightLine(line({ qty: '2' }))).toBe(false);
  });

  it('is still a weight after the server dropped its zeros ("2.000" came back as "2")', () => {
    const pulled = line({ qty: '2', menu_item_id: 'kilo' });
    expect(isWeightLine(pulled)).toBe(false);
    expect(isWeightLine(pulled, new Set(['kilo']))).toBe(true);
    const rows = ticketRows({ id: 'o', lines: [pulled] } as unknown as Order, new Set(['kilo']));
    expect(rows.map((row) => row.weight)).toEqual([true]);
    // It counts as one thing on the menu button and the ticket, never as 2 pieces.
    expect(pieces(rows)).toBe(1);
    expect(unsentByItem(rows).get('kilo')).toBe(1);
    expect(ticketRows({ id: 'o', lines: [pulled] } as unknown as Order)[0]?.weight).toBe(false);
  });

  it('has no "one more" on a line a manager allowed under the floor (#750): that goes by its sheet', () => {
    const approval = { at: 'x', authorized_by: 'm', authorization_proof: 'p' };
    const rows = (extra: Record<string, unknown>) =>
      ticketRows({ id: 'o', lines: [line(extra)] } as unknown as Order);
    expect(rows({}).map(steppable)).toEqual([true]);
    expect(rows({ price_approval: approval }).map(steppable)).toEqual([false]);
    expect(rows({ qty: '2', menu_item_id: 'kilo', sold_by_weight: true }).map(steppable)).toEqual([
      false,
    ]);
  });

  it('says so itself when it was sold by weight (#760), whatever the menu holds', () => {
    const kilo = line({ qty: '2', menu_item_id: 'gone', sold_by_weight: true });
    expect(isWeightLine(kilo)).toBe(true);
    expect(isWeightLine(kilo, new Set())).toBe(true);
    const count = line({ qty: '2', menu_item_id: 'kilo', sold_by_weight: false });
    expect(isWeightLine(count, new Set(['kilo']))).toBe(false);
    // no fact (an old line, or null): the menu answers, as before
    const old = line({ qty: '2', menu_item_id: 'kilo', sold_by_weight: null });
    expect(isWeightLine(old, new Set(['kilo']))).toBe(true);
    expect(isWeightLine(old)).toBe(false);
  });

  it('is said in kilos without trailing zeros', () => {
    expect(kilosText(decimal('0.350'))).toBe('0.35 kg');
    expect(kilosText(decimal('2.000'))).toBe('2 kg');
  });

  it('keeps its weight, price and seat when it is put on the order again', () => {
    expect(inputOf(line({ qty: '0.350', price: 48000, seat: 2 }), null)).toMatchObject({
      weightKg: '0.350',
      unitPrice: 48000,
      seat: 2,
    });
    expect(inputOf(line({ qty: '3', price: 9000 }), 4)).toMatchObject({ qty: 4, unitPrice: 9000 });
  });
});

describe('the estimate on the sheet', () => {
  const taco = { price: 2500 } as MenuItem;
  it('is the exact amount, rounded half up once', () => {
    expect(estimateCentavos({ unit: 4999, extras: 0, qty: '0.333' })).toBe(1665);
    expect(estimateCentavos({ unit: taco.price, extras: 500, qty: '3' })).toBe(9000);
    expect(estimateCentavos({ unit: 48000, extras: 0, qty: '0.35' })).toBe(16800);
  });
});

describe('the seats to choose from', () => {
  it('goes from 1 to the guests, or the highest seat used, and one more', () => {
    expect(seatChoices({ guests: 4, used: [1, 2], current: null })).toEqual([1, 2, 3, 4]);
    expect(seatChoices({ guests: null, used: [3], current: null })).toEqual([1, 2, 3]);
    expect(seatChoices({ guests: null, used: [], current: null })).toEqual([1, 2, 3, 4]);
    expect(seatChoices({ guests: 2, used: [], current: 6 })).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
