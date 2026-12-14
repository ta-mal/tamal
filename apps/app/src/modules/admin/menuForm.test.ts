import { describe, expect, it } from 'vitest';
import { centavos, decimal, type MenuItem } from '@tamal/api-client';
import {
  afterAvailability,
  availabilityBody,
  createBody,
  duplicateBody,
  formatCents,
  type ItemForm,
  mergeFresh,
  pesosToCents,
  updateBody,
  validateItem,
} from './menuForm';

const CAT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const ITEM: MenuItem = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Taco de bistec',
  short_name: 'T bistec',
  category_id: CAT,
  kind: 'dish',
  price: centavos(2800),
  tax_rate: decimal('0.16'),
  station_id: '44444444-4444-4444-8444-444444444444',
  modifier_group_ids: ['55555555-5555-4555-8555-555555555555'],
  sku: 'TB-1',
  sort_order: 3,
  is_active: true,
  is_available: true,
  open_price: false,
  sold_by_weight: false,
  min_weight_kg: null,
  version: 4,
};

describe('pesosToCents', () => {
  it('reads pesos with up to two decimals into whole centavos', () => {
    expect(pesosToCents('85')).toBe(8500);
    expect(pesosToCents('85.5')).toBe(8550);
    expect(pesosToCents('85.50')).toBe(8550);
    expect(pesosToCents(' $1,250.05 ')).toBe(125005);
    expect(pesosToCents('0')).toBe(0);
    expect(pesosToCents('.5')).toBe(50);
  });
  it('never goes through a float', () => {
    // 19.99 * 100 is 1998.9999999999998 in floating point.
    expect(pesosToCents('19.99')).toBe(1999);
    expect(pesosToCents('1.15')).toBe(115);
    expect(pesosToCents('0.29')).toBe(29);
  });
  it('refuses empty, negative, words, a third decimal and an amount too big to store', () => {
    for (const bad of [
      '',
      '  ',
      '-5',
      'diez',
      '12.345',
      '1.2.3',
      '12,5,5',
      '$',
      '9007199254740992',
    ]) {
      expect(pesosToCents(bad), bad).toBeNull();
    }
  });
});

describe('formatCents', () => {
  it('shows pesos with two decimals and thousands', () => {
    expect(formatCents(centavos(2800))).toBe('$28.00');
    expect(formatCents(centavos(5))).toBe('$0.05');
    expect(formatCents(centavos(125005))).toBe('$1,250.05');
    expect(formatCents(centavos(0))).toBe('$0.00');
  });
});

describe('validateItem', () => {
  const ok: ItemForm = { name: 'Agua', categoryId: CAT, price: '25' };
  it('accepts a name, a category and a price', () => {
    expect(validateItem(ok)).toEqual({});
  });
  it('names each missing or bad field', () => {
    expect(validateItem({ ...ok, name: '   ' })).toEqual({ name: true });
    expect(validateItem({ ...ok, name: 'x'.repeat(121) })).toEqual({ name: true });
    expect(validateItem({ ...ok, categoryId: '' })).toEqual({ category: true });
    expect(validateItem({ ...ok, price: '' })).toEqual({ price: true });
    expect(validateItem({ ...ok, price: '1.234' })).toEqual({ price: true });
    expect(validateItem({ name: '', categoryId: '', price: 'x' })).toEqual({
      name: true,
      category: true,
      price: true,
    });
  });
});

describe('createBody', () => {
  it('sends only the name, the category and the price in centavos', () => {
    expect(createBody({ name: '  Agua de horchata ', categoryId: CAT, price: '25.50' })).toEqual({
      name: 'Agua de horchata',
      category_id: CAT,
      price: 2550,
    });
  });
});

describe('updateBody', () => {
  it('sends what changed and the version it was read at', () => {
    expect(updateBody(ITEM, { name: 'Taco de bistec', categoryId: CAT, price: '30' })).toEqual({
      price: 3000,
      version: 4,
    });
    expect(updateBody(ITEM, { name: ' Taco de res ', categoryId: OTHER, price: '28.00' })).toEqual({
      name: 'Taco de res',
      category_id: OTHER,
      version: 4,
    });
  });
  it('is null when nothing changed', () => {
    expect(updateBody(ITEM, { name: 'Taco de bistec', categoryId: CAT, price: '28' })).toBeNull();
  });
});

describe('mergeFresh', () => {
  const fresh: MenuItem = { ...ITEM, name: 'Taco de res', price: centavos(3200), version: 5 };
  it('keeps what the person typed and takes the new value of what they did not touch', () => {
    const typed: ItemForm = { name: 'Taco de bistec', categoryId: OTHER, price: '28.00' };
    // Name and price untouched: the other person's values. Category typed: kept.
    expect(mergeFresh(ITEM, fresh, typed)).toEqual({
      name: 'Taco de res',
      categoryId: OTHER,
      price: '32.00',
    });
  });
  it('keeps every field the person changed', () => {
    const typed: ItemForm = { name: 'Taco grande', categoryId: CAT, price: '40' };
    expect(mergeFresh(ITEM, fresh, typed)).toEqual({
      name: 'Taco grande',
      categoryId: CAT,
      price: '40',
    });
  });
});

describe('availabilityBody', () => {
  it('marks a dish sold out at one location, with the version it was read at', () => {
    expect(availabilityBody(ITEM, false, 'loc-1')).toEqual({
      is_available: false,
      location_id: 'loc-1',
      version: 4,
    });
  });
  it('puts it back on sale; with no location asked, the item is for every location', () => {
    expect(availabilityBody(ITEM, true, null)).toEqual({ is_available: true, version: 4 });
  });
});

describe('afterAvailability', () => {
  it('takes only the new version: the saved answer shows a location own price and tax', () => {
    const saved: MenuItem = {
      ...ITEM,
      price: centavos(3500),
      tax_rate: decimal('0.08'),
      is_available: false,
      version: 5,
    };
    const next = afterAvailability(ITEM, saved);
    expect(next).toEqual({ ...ITEM, version: 5 });
    expect(next.price).toBe(2800);
  });
});

describe('duplicateBody', () => {
  it('copies what the dish is, with a new name, and leaves its SKU and ids behind', () => {
    const body = duplicateBody(ITEM);
    expect(body).toEqual({
      name: 'Taco de bistec (copia)',
      short_name: 'T bistec',
      category_id: CAT,
      kind: 'dish',
      price: 2800,
      tax_rate: '0.16',
      station_id: '44444444-4444-4444-8444-444444444444',
      modifier_group_ids: ['55555555-5555-4555-8555-555555555555'],
      sort_order: 3,
      open_price: false,
      sold_by_weight: false,
    });
    expect(body).not.toHaveProperty('sku');
    expect(body).not.toHaveProperty('id');
    expect(body).not.toHaveProperty('version');
  });
  it('keeps the name within 120 characters', () => {
    const long = { ...ITEM, name: 'a'.repeat(120) };
    const name = duplicateBody(long).name;
    expect(name.length).toBeLessThanOrEqual(120);
    expect(name.endsWith(' (copia)')).toBe(true);
  });
  it('copies the weight rules of an item sold by weight', () => {
    const body = duplicateBody({ ...ITEM, sold_by_weight: true, min_weight_kg: decimal('0.1') });
    expect(body.sold_by_weight).toBe(true);
    expect(body.min_weight_kg).toBe('0.1');
  });
});
