import { describe, expect, it } from 'vitest';
import { formatUsd, rateText } from '../../../stringsDollars';
import {
  dollarRateOn,
  parseUsd,
  pickDollars,
  readDollarDraft,
  usdBills,
  withoutDollars,
} from './dollars';

/** TM-2105 (proposed, design 08 section 6.1): Cobrar's "Dólares". */
describe('the US bills Cobrar offers', () => {
  it('are the bills that cover what is charged, smallest first, at most three', () => {
    // $300.00 at 17.25: US$20 ($345) covers it, US$5 and US$10 do not
    expect(usdBills(30000, '17.25')).toEqual([2000, 5000, 10000]);
    expect(usdBills(5000, '17.25')).toEqual([500, 1000, 2000]);
    expect(usdBills(500000, '17.25')).toEqual([]);
  });
});

describe('dollars typed', () => {
  it('are read as US cents, never as a float', () => {
    expect(parseUsd('20')).toBe(2000);
    expect(parseUsd('20.5')).toBe(2050);
    expect(parseUsd('0.29')).toBe(29);
    expect(parseUsd('US$1,234.56')).toBe(123456);
    expect(parseUsd('')).toBeNull();
    expect(parseUsd('2.345')).toBeNull();
    expect(parseUsd('-3')).toBeNull();
  });
});

describe('the day’s rate', () => {
  const rate = { business_date: '2026-12-13', rate: '17.25' };
  it('is offered only on its business date and while set', () => {
    expect(dollarRateOn({ dollar_rate: rate }, '2026-12-13')).toBe('17.25');
    expect(dollarRateOn({ dollar_rate: rate }, '2026-12-14')).toBeNull();
    expect(dollarRateOn({ dollar_rate: { ...rate, rate: null } }, '2026-12-13')).toBeNull();
    expect(dollarRateOn({}, '2026-12-13')).toBeNull();
    expect(dollarRateOn(null, '2026-12-13')).toBeNull();
  });
});

describe('a dollar payment drafted', () => {
  const check = { due: 30000, total: 30000 };
  const form = {
    method: 'cash' as const,
    amountText: '300.00',
    tip: 'none',
    tipText: '',
    tenderedText: '',
    reference: '',
    usdText: '20',
  };

  it('is cash with usd, tendered the dollars’ peso value and the change in pesos', () => {
    const draft = readDollarDraft(form, check, '17.25');
    expect(draft).toMatchObject({
      ok: true,
      charged: 30000,
      change: 4500,
      worth: 34500,
      input: {
        method: 'cash',
        amount: 30000,
        tip: 0,
        tendered: 34500,
        usd: { amount: 2000, rate: '17.25' },
      },
    });
  });

  it('dollars worth less than the charge pay that much, with no change', () => {
    const draft = readDollarDraft({ ...form, usdText: '10' }, check, '17.25');
    expect(draft).toMatchObject({
      ok: true,
      partial: true,
      charged: 17250,
      change: 0,
      input: { amount: 17250, tip: 0, tendered: 17250, usd: { amount: 1000 } },
    });
  });

  it('keeps amount + tip + change = tendered with a tip, also when partial', () => {
    const tipped = { ...form, tip: 'other', tipText: '30' };
    const full = readDollarDraft(tipped, check, '17.25');
    if (!full.ok) throw new Error('expected a draft');
    expect(full.input).toMatchObject({ amount: 30000, tip: 3000, tendered: 34500 });
    expect(full.change).toBe(1500);
    // US$18 = $310.50: the bill is covered, $10.50 of the tip
    const part = readDollarDraft({ ...tipped, usdText: '18' }, check, '17.25');
    if (!part.ok) throw new Error('expected a draft');
    expect(part.input).toMatchObject({ amount: 30000, tip: 1050, tendered: 31050 });
    expect(part.change).toBe(0);
  });

  it('asks for the dollars when nothing or something unreadable is typed', () => {
    expect(readDollarDraft({ ...form, usdText: '' }, check, '17.25')).toMatchObject({
      ok: false,
      problem: 'usd_bad',
    });
    expect(readDollarDraft({ ...form, usdText: 'veinte' }, check, '17.25')).toMatchObject({
      ok: false,
      problem: 'usd_bad',
    });
  });

  it('keeps the amount’s own problems first', () => {
    expect(readDollarDraft({ ...form, amountText: '400' }, check, '17.25')).toMatchObject({
      ok: false,
      problem: 'amount_over',
    });
  });
});

describe('picking Dólares and leaving it', () => {
  const card = {
    method: 'card' as const,
    amountText: '300.00',
    tip: '15',
    tipText: '',
    tenderedText: '',
    reference: '1234',
  };
  it('is cash with dollars, with cash’s own tip; another method drops the dollars', () => {
    const picked = pickDollars(card);
    expect(picked).toMatchObject({ method: 'cash', dollars: true, usdText: '', tip: 'none' });
    const typed = { ...picked, usdText: '20' };
    const back = withoutDollars(typed);
    expect(back.dollars).toBeUndefined();
    expect(back.usdText).toBeUndefined();
    expect(back.method).toBe('cash');
  });
});

describe('the copy', () => {
  it('reads dollars and rates as a person does', () => {
    expect(formatUsd(2000)).toBe('US$20.00');
    expect(formatUsd(123456)).toBe('US$1,234.56');
    expect(formatUsd(-500)).toBe('-US$5.00');
    expect(rateText('17.2500')).toBe('17.25');
    expect(rateText('17.3456')).toBe('17.3456');
    expect(rateText('18')).toBe('18.00');
  });
});
