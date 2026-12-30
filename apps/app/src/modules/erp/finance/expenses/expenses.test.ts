import { describe, expect, it } from 'vitest';
import {
  type ExpenseLike,
  canRecordExpense,
  categoryParts,
  eraseDigit,
  newestFirst,
  pushDigits,
  topCategories,
  amountText,
  METHODS,
  METHOD_NAMES,
} from './expenses';

describe('the money keypad', () => {
  it('shifts digits in from the right, like a cash register, in integer centavos', () => {
    let c = 0;
    for (const d of '125050') c = pushDigits(c, d);
    expect(c).toBe(125050); // $1,250.50
    expect(Number.isInteger(c)).toBe(true);
  });
  it('has a 00 key that adds two digits', () => {
    expect(pushDigits(pushDigits(0, '5'), '00')).toBe(500);
  });
  it('erases the last digit', () => {
    expect(eraseDigit(125050)).toBe(12505);
    expect(eraseDigit(5)).toBe(0);
    expect(eraseDigit(0)).toBe(0);
  });
  it('ignores a digit that would pass 9,999,999.99 pesos', () => {
    expect(pushDigits(99_999_999, '1')).toBe(99_999_999);
    expect(pushDigits(9_999_999, '9')).toBe(99_999_999);
    expect(pushDigits(0, '0')).toBe(0);
  });
  it('says the amount as pesos with two decimals', () => {
    expect(amountText(125050)).toBe('$1,250.50');
    expect(amountText(0)).toBe('$0.00');
    expect(amountText(5)).toBe('$0.05');
  });
});

describe('who may record an expense', () => {
  it('needs finance.write: owner and admin yes; manager and cashier no', () => {
    expect(canRecordExpense('owner')).toBe(true);
    expect(canRecordExpense('admin')).toBe(true);
    expect(canRecordExpense('manager')).toBe(false);
    expect(canRecordExpense('cashier')).toBe(false);
  });
});

describe('method names', () => {
  it('say every payment method in Spanish', () => {
    expect(METHOD_NAMES).toMatchObject({ voucher: 'Vales', other: 'Otro', cash: 'Efectivo' });
  });
});

describe('method chips', () => {
  it('map to the contract enum', () => {
    expect(METHODS.map((m) => m.value)).toEqual(['cash', 'card', 'transfer']);
  });
});

const cat = (id: string, active = true) => ({ id, name: id, is_active: active });
const exp = (
  category_id: string,
  business_date = '2026-12-01',
  created_at = '2026-12-01T10:00:00Z',
) => ({ category_id, business_date, created_at }) satisfies ExpenseLike;

describe('top categories', () => {
  it('ranks by how often recent expenses used them, then API order, max 5', () => {
    const cats = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => cat(id));
    const used = [exp('h'), exp('h'), exp('g'), exp('c'), exp('c'), exp('c')];
    expect(topCategories(cats, used).map((c) => c.id)).toEqual(['c', 'h', 'g', 'a', 'b']);
  });
  it('always ends with "Otros", however little or much it is used', () => {
    const cats = ['Otros', 'a', 'b', 'c', 'd', 'e', 'f'].map((id) => cat(id));
    const ends = ['a', 'b', 'c', 'd', 'e', 'Otros'];
    expect(topCategories(cats, []).map((c) => c.id)).toEqual(ends);
    expect(topCategories(cats, [exp('Otros')]).map((c) => c.id)).toEqual(ends);
    expect(topCategories([cat('Otros', false), cat('a')], []).map((c) => c.id)).toEqual(['a']);
  });
  it('falls back to the API order with no expenses, and skips archived ones', () => {
    const cats = [cat('a', false), cat('b'), cat('c')];
    expect(topCategories(cats, []).map((c) => c.id)).toEqual(['b', 'c']);
  });
});

describe('newest first', () => {
  it('orders by business date, then by creation time', () => {
    const rows = [
      exp('a', '2026-12-01', '2026-12-01T10:00:00Z'),
      exp('b', '2026-12-05', '2026-12-05T09:00:00Z'),
      exp('c', '2026-12-05', '2026-12-05T11:00:00Z'),
    ];
    expect(newestFirst(rows).map((r) => r.category_id)).toEqual(['c', 'b', 'a']);
  });
});

describe('categoryParts', () => {
  const categories = ['gas', 'luz', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ id }));

  it('adds up the centavos of each category, in the order of the categories whatever the amounts', () => {
    const parts = categoryParts(
      [
        { category_id: 'gas', amount: 10_050 },
        { category_id: 'luz', amount: 40_000 },
        { category_id: 'gas', amount: 5 },
      ],
      categories,
    );
    expect(parts.map((p) => [p.id, p.value])).toEqual([
      ['gas', 10_055],
      ['luz', 40_000],
    ]);
  });

  it('keeps the colour of a category whatever its amount, and past six it is grey', () => {
    const color = (id: string, amount: number) =>
      categoryParts([{ category_id: id, amount }], categories)[0]?.color;
    expect(color('gas', 1)).toBe(color('gas', 900));
    expect(color('gas', 1)).not.toBe(color('luz', 1));
    expect(color('g', 1)).toBe('var(--chart-neutral)');
    expect(color('unknown', 1)).toBe('var(--chart-neutral)');
  });
});
