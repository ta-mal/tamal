import { describe, expect, it } from 'vitest';
import type { MenuItem } from '@tamal/api-client';
import { answered, type ItemForm, type Mark } from './menuForm';
import { allStored, anyStored, dishStored, NOTHING, type Stored, withStored } from './stored';

const form = (price: string): ItemForm => ({ name: 'Taco', categoryId: 'c', price });
const dish = { name: 'Taco', form: form('60'), marks: {} };
const prices = { herb: { name: 'Hoja', price: '$200.00' } };
const has = (s: Partial<Stored>): Stored => ({ ...NOTHING, ...s });

describe('what is said of what is stored', () => {
  it('is nothing when nothing is', () => {
    expect(anyStored(NOTHING)).toBe(false);
    expect(withStored(NOTHING, false, 'Falló.')).toBe('Falló.');
  });
  it('names the dish only while the form says what was stored', () => {
    expect(dishStored(has({ dish }), form('60'), {})).toBe(true);
    expect(dishStored(has({ dish }), form('70'), {})).toBe(false);
    expect(withStored(has({ dish, prices }), true, 'Falló.')).toBe(
      '“Taco” se guardó. El precio de Hoja se guardó: $200.00. Falló.',
    );
    expect(withStored(has({ dish }), false, 'Falló.')).toBe(
      'Lo que mandaste antes sí se guardó. Falló.',
    );
  });
  describe('the server has what is typed, field by field', () => {
    const base: ItemForm = {
      name: 'Taco',
      categoryId: 'c',
      price: '60.00',
      taxRate: '0.16',
      description: 'Con queso',
    };
    const mark = (soldOut: boolean, available: boolean): Mark => ({
      seen: { is_available: !soldOut } as MenuItem,
      available,
    });
    const of = (typed: Partial<ItemForm>, server: Partial<NonNullable<Stored['dish']>> = {}) =>
      [
        has({ dish: { name: 'Taco', form: base, marks: {}, ...server } }),
        { ...base, ...typed },
      ] as const;
    it.each<[string, Partial<ItemForm>, boolean]>([
      ['name, with spaces around', { name: ' Taco ' }, true],
      ['name, another', { name: 'Taca' }, false],
      ['price, written shorter', { price: '60' }, true],
      ['price, another', { price: '60.50' }, false],
      ['category, another', { categoryId: 'd' }, false],
      ['IVA, another', { taxRate: '0.08' }, false],
      ['IVA of the restaurant, not sent yet', { taxRate: '' }, false],
      ['description, with spaces around', { description: 'Con queso ' }, true],
      ['description, taken out', { description: '' }, false],
    ])('%s', (_, typed, same) => {
      expect(dishStored(...of(typed), {})).toBe(same);
    });
    it('IVA of the restaurant, once it went in', () => {
      const typed = { ...base, taxRate: '' };
      expect(dishStored(of({})[0], answered(typed, typed, base), {})).toBe(true);
      // chosen after another rate was sent: it did not go
      expect(answered(typed, { ...typed, taxRate: '0.16' }, base).taxRate).toBe('');
      // sent, and another chosen since
      expect(answered({ ...typed, taxRate: '0.08' }, typed, base).taxRate).toBe('0.08');
    });
    it('price for every location: only when it is in all of them', () => {
      expect(dishStored(...of({}, { inAll: 6000 }), {}, true)).toBe(true);
      expect(dishStored(...of({}, { inAll: false }), {}, true)).toBe(false);
      expect(dishStored(...of({}), {}, true)).toBe(false);
    });
    it('Agotado: what was sent, or else what was read', () => {
      expect(dishStored(...of({}, { marks: { p: false } }), { p: mark(false, false) })).toBe(true);
      expect(dishStored(...of({}, { marks: { p: false } }), { p: mark(false, true) })).toBe(false);
      expect(dishStored(...of({}), { p: mark(true, false) })).toBe(true);
      expect(dishStored(...of({}), { p: mark(true, true) })).toBe(false);
    });
  });
  it('does not say that the dish was saved when only a price was', () => {
    const price = 'El precio de Hoja se guardó: $200.00.';
    expect(allStored(has({ prices }), 'Dice.', new Set(['herb']))).toBe(price);
    expect(allStored(has({ prices, recipe: true }), 'Dice.', new Set(['herb']))).toBe('Dice.');
    expect(allStored(has({ prices, dish }), 'Dice.', new Set())).toBe(`Dice. ${price}`);
  });
});
