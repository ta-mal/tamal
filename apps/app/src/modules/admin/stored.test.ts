import { describe, expect, it } from 'vitest';
import type { ItemForm } from './menuForm';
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
  it('does not say that the dish was saved when only a price was', () => {
    const price = 'El precio de Hoja se guardó: $200.00.';
    expect(allStored(has({ prices }), 'Dice.', new Set(['herb']))).toBe(price);
    expect(allStored(has({ prices, recipe: true }), 'Dice.', new Set(['herb']))).toBe('Dice.');
    expect(allStored(has({ prices, dish }), 'Dice.', new Set())).toBe(`Dice. ${price}`);
  });
});
