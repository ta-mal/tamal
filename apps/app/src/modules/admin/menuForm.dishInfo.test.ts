import { describe, expect, it } from 'vitest';
import { centavos, decimal, type MenuItem } from '@tamal/api-client';
import {
  createBody,
  formOf,
  type ItemForm,
  mergeFresh,
  updateBody,
  validateItem,
} from './menuForm';

/** #1544: the owner writes what a dish has and marks its allergens in the menu editor. */

const CAT = '11111111-1111-4111-8111-111111111111';
const ITEM: MenuItem = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Tacos al pastor',
  category_id: CAT,
  kind: 'dish',
  price: centavos(6500),
  tax_rate: decimal('0.16'),
  version: 4,
};
const form = (extra: Partial<ItemForm> = {}): ItemForm => ({ ...formOf(ITEM), ...extra });

describe('dish info in the menu editor', () => {
  it('starts from what the dish has', () => {
    expect(formOf(ITEM)).toMatchObject({ description: '', allergens: [] });
    const told = { ...ITEM, description: 'Con piña', allergens: ['peanut' as const] };
    expect(formOf(told)).toMatchObject({ description: 'Con piña', allergens: ['peanut'] });
  });

  it('keeps an allergen this app does not know when the owner ticks another (review of #1548)', () => {
    const lupin = 'lupin' as unknown as NonNullable<MenuItem['allergens']>[number];
    const newer = { ...ITEM, allergens: [lupin] };
    const ticked = {
      ...formOf(newer),
      allergens: [...(formOf(newer).allergens ?? []), 'egg' as const],
    };
    expect(updateBody(newer, ticked)?.allergens).toEqual(['egg', lupin]);
    expect(updateBody(newer, formOf(newer))?.allergens).toBeUndefined();
    expect(createBody(formOf(newer), null, newer).allergens).toEqual([lupin]);
  });

  it('refuses a description over 240 characters', () => {
    expect(validateItem(form({ description: 'x'.repeat(241) })).description).toBe(true);
    expect(validateItem(form({ description: 'x'.repeat(240) })).description).toBeUndefined();
  });

  it('sends a new dish its description and allergens, in the contract order', () => {
    const body = createBody(form({ description: '  Con piña ', allergens: ['sesame', 'peanut'] }));
    expect(body.description).toBe('Con piña');
    expect(body.allergens).toEqual(['peanut', 'sesame']);
    const bare = createBody(form());
    expect('description' in bare || 'allergens' in bare).toBe(false);
  });

  it('sends only what changed, a blank description as null and no allergens as []', () => {
    const told = { ...ITEM, description: 'Con piña', allergens: ['peanut' as const] };
    expect(updateBody(told, formOf(told))).toBeNull();
    expect(updateBody(told, { ...formOf(told), allergens: ['peanut'] })).toBeNull();
    expect(updateBody(told, { ...formOf(told), description: ' ' })).toEqual({
      description: null,
      version: 4,
    });
    expect(updateBody(told, { ...formOf(told), allergens: ['milk', 'peanut'] })).toEqual({
      allergens: ['peanut', 'milk'],
      version: 4,
    });
    expect(updateBody(told, { ...formOf(told), allergens: [] })).toEqual({
      allergens: [],
      version: 4,
    });
  });

  it('keeps what this person changed when someone else saved first', () => {
    const fresh = { ...ITEM, description: 'Nueva', allergens: ['milk' as const], version: 5 };
    const typed = { ...formOf(ITEM), allergens: ['egg' as const] };
    expect(mergeFresh(ITEM, fresh, typed)).toMatchObject({
      description: 'Nueva',
      allergens: ['egg'],
    });
  });

  it('copies them onto a duplicate', () => {
    const told = { ...ITEM, description: 'Con piña', allergens: ['peanut' as const] };
    expect(createBody(formOf(told), null, told)).toMatchObject({
      description: 'Con piña',
      allergens: ['peanut'],
    });
  });
});
