import { describe, expect, it } from 'vitest';
import { centavos, decimal, type MenuItem } from '@tamal/api-client';
import {
  afterDishRefusal,
  availabilityBody,
  copyName,
  createBody,
  formOf,
  formatCents,
  type ItemForm,
  markOf,
  markPending,
  mergeFresh,
  mergeMark,
  nameTaken,
  settleForm,
  settleMark,
  normRate,
  pesosToCents,
  ratePercent,
  taxChoices,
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

describe('a create for one location (TM-743)', () => {
  const PLACE = '55555555-5555-4555-8555-555555555555';
  it('carries the location when one is given, and none otherwise', () => {
    const form = { name: 'Gordita', categoryId: CAT, price: '40' };
    expect(createBody(form, PLACE)).toMatchObject({ location_id: PLACE, price: 4000 });
    expect(createBody(form, null)).not.toHaveProperty('location_id');
    expect(createBody(form)).not.toHaveProperty('location_id');
  });
});

describe('what to do when a dish for every location is refused (TM-765)', () => {
  const A = { id: '55555555-5555-4555-8555-555555555555', name: 'Centro' };
  const B = { id: '66666666-6666-4666-8666-666666666666', name: 'Polanco' };
  it('an account that sees every location has nothing to retry', () => {
    expect(afterDishRefusal(true, [A, B])).toEqual({ k: 'none' });
    expect(afterDishRefusal(true, [A])).toEqual({ k: 'none' });
  });
  it('a limited account that sees one location retries for it', () => {
    expect(afterDishRefusal(false, [A])).toEqual({ k: 'retry', place: A });
  });
  it('a limited account that sees several asks which one, with no retry', () => {
    expect(afterDishRefusal(false, [A, B])).toEqual({ k: 'choose' });
  });
  it('a limited account that sees none has nothing to retry', () => {
    expect(afterDishRefusal(false, [])).toEqual({ k: 'none' });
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
  // TM-820: with several locations the price is one location's, and says which.
  const POLANCO = '66666666-6666-4666-8666-666666666666';
  it('writes a new price for the location it was picked for', () => {
    const form = { name: 'Taco de bistec', categoryId: CAT, price: '35.50' };
    expect(updateBody(ITEM, form, null, POLANCO)).toEqual({
      price: 3550,
      location_id: POLANCO,
      version: 4,
    });
  });
  it('compares with the price at that location, not the dish list price', () => {
    const polanco = { ...ITEM, price: centavos(3500) };
    const form = { name: 'Taco de bistec', categoryId: CAT, price: '35' };
    expect(updateBody(polanco, form, null, POLANCO)).toBeNull();
    expect(updateBody(ITEM, form, null, POLANCO)).toEqual({
      price: 3500,
      location_id: POLANCO,
      version: 4,
    });
  });
  it('leaves the location out when only the name changes', () => {
    const form = { name: 'Taco de res', categoryId: CAT, price: '28' };
    expect(updateBody(ITEM, form, null, POLANCO)).toEqual({ name: 'Taco de res', version: 4 });
  });
  it('sends the price typed for every location even when it equals the one shown', () => {
    // Read with no location, the API answers with one location's price; typing it again is
    // how a person makes every location match it.
    const form = { name: 'Taco de bistec', categoryId: CAT, price: '28' };
    expect(updateBody(ITEM, form, null, null, true)).toEqual({ price: 2800, version: 4 });
    expect(updateBody(ITEM, form, null, null, false)).toBeNull();
    const renamed = { ...form, name: 'Taco de res' };
    expect(updateBody(ITEM, renamed, null, null, false)).toEqual({
      name: 'Taco de res',
      version: 4,
    });
  });
  it('sends no location for a price of every location', () => {
    const form = { name: 'Taco de bistec', categoryId: CAT, price: '30' };
    expect(updateBody(ITEM, form, null, null)).toEqual({ price: 3000, version: 4 });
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

describe('a sold-out mark not saved yet', () => {
  const out = (since: string, by: string | null = null): MenuItem => ({
    ...ITEM,
    is_available: false,
    sold_out: { since, ends_at: null, by },
  });
  it('waits only while it differs from what was read', () => {
    expect(markPending(markOf(ITEM))).toBe(false);
    expect(markPending({ seen: ITEM, available: false })).toBe(true);
    expect(markPending(markOf(out('2026-12-30T10:00:00Z')))).toBe(false);
  });
  it('is kept when nobody touched the mark, though the dish changed', () => {
    const fresh = { ...ITEM, name: 'Otro', version: 5 };
    expect(mergeMark({ seen: ITEM, available: false }, fresh)).toEqual({
      seen: fresh,
      available: false,
    });
  });
  it('gives way to a mark made meanwhile, also one that looks the same', () => {
    const first = out('2026-12-30T10:00:00Z', 'chuy');
    const second = out('2026-12-30T11:00:00Z', 'beto');
    expect(mergeMark({ seen: first, available: true }, second)).toEqual(markOf(second));
    expect(mergeMark({ seen: ITEM, available: false }, first)).toEqual(markOf(first));
  });
});

describe('a save with no answer, once the dish is read again', () => {
  const was = formOf(ITEM);
  const sent = { ...was, price: '30' };
  it('went in: the form that repeats it has nothing left, one put back does', () => {
    const now = { ...was, price: '30.00' };
    expect(settleForm(was, sent, now, sent)).toMatchObject({
      form: now,
      stored: true,
      others: false,
    });
    expect(settleForm(was, sent, now, was)).toMatchObject({
      form: was,
      stored: true,
      others: false,
    });
  });
  it('did not go in: what is typed waits', () => {
    expect(settleForm(was, sent, was, sent)).toMatchObject({
      form: sent,
      stored: false,
      others: false,
    });
  });
  it('is not mistaken for a change of someone else, in any field', () => {
    const third = { ...was, price: '31.00' };
    expect(settleForm(was, sent, third, sent)).toMatchObject({
      form: sent,
      stored: false,
      others: true,
    });
    const other = { ...was, price: '30.00', description: 'Con piña' };
    expect(settleForm(was, sent, other, sent)).toMatchObject({
      form: other,
      stored: true,
      others: true,
    });
  });
  it('takes the rate that "Como el restaurante" became', () => {
    const old = { ...was, taxRate: '0.08' };
    expect(settleForm(old, { ...old, taxRate: '' }, was, { ...old, taxRate: '' })).toMatchObject({
      form: was,
      stored: true,
      others: false,
    });
  });
  it('says that the same rate as before may be "Como el restaurante" already', () => {
    const sentRate = { ...was, taxRate: '' };
    const same = { ...was, taxRate: '0.16' };
    expect(settleForm(same, sentRate, same, sentRate)).toEqual({
      form: sentRate,
      stored: false,
      others: false,
      untold: true,
    });
  });
  it('a price for every location went in only when each of them has it', () => {
    const now = { ...was, price: sent.price };
    expect(settleForm(was, sent, now, sent, true)).toMatchObject({ form: now, stored: true });
    // another person put that same price at the location that shows
    expect(settleForm(was, sent, now, sent, false)).toMatchObject({
      form: sent,
      stored: false,
      others: true,
    });
  });
  it('knows a mark of the back office from the one of a tablet', () => {
    const out = (by: string | null): MenuItem => ({
      ...ITEM,
      is_available: false,
      sold_out: { since: '2026-12-30T10:00:00Z', ends_at: null, by },
    });
    const putBack = { seen: ITEM, available: true };
    expect(settleMark(putBack, false, out(null))).toEqual({
      mark: { seen: out(null), available: true },
      stored: true,
      others: false,
    });
    expect(settleMark(putBack, false, out('beto'))).toEqual({
      mark: markOf(out('beto')),
      stored: false,
      others: true,
    });
    expect(settleMark(markOf(ITEM), undefined, out('beto')).others).toBe(false);
  });
});

describe('a name used twice', () => {
  const menu = [ITEM, { ...ITEM, id: 'b', name: 'Café de olla' }];
  it('is found whatever its accents, capitals and spaces', () => {
    expect(nameTaken(' CAFE de olla ', null, menu)).toBe(true);
    expect(nameTaken('Café', null, menu)).toBe(false);
    expect(nameTaken('Café de olla', ITEM, menu)).toBe(true);
  });
  it('never stops a dish that keeps its own name', () => {
    expect(nameTaken(ITEM.name, ITEM, [...menu, { ...ITEM, id: 'c' }])).toBe(false);
  });
});

describe('a copy of a dish', () => {
  const copyOf = (dish: MenuItem, change: Partial<ItemForm> = {}) =>
    createBody({ ...formOf(dish), name: copyName(dish.name), ...change }, null, dish);
  it('takes what the dish is and leaves its SKU, kitchen name, mark and ids behind', () => {
    const sold: MenuItem = {
      ...ITEM,
      is_available: false,
      sold_out: { since: null, ends_at: null, by: null },
      has_recipe: true,
    };
    expect(copyOf(sold)).toEqual({
      name: 'Taco de bistec (copia)',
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
  });
  it('keeps the name within 120 characters', () => {
    const name = copyName('a'.repeat(120));
    expect(name).toHaveLength(120);
    expect(name.endsWith(' (copia)')).toBe(true);
  });
  it('never cuts an emoji in half', () => {
    expect(copyName(`${'a'.repeat(111)}🌮🌮`)).toBe(`${'a'.repeat(111)} (copia)`);
  });
  it('takes the weight rules of an item sold by weight', () => {
    expect(copyOf({ ...ITEM, sold_by_weight: true, min_weight_kg: decimal('0.1') })).toMatchObject({
      sold_by_weight: true,
      min_weight_kg: '0.1',
    });
  });
  it('sends what the form says over what the dish had', () => {
    const body = copyOf(ITEM, { taxRate: '', stationId: '', groupIds: [] });
    expect(body).not.toHaveProperty('tax_rate');
    expect(body).not.toHaveProperty('station_id');
    expect(body).not.toHaveProperty('modifier_group_ids');
  });
  it('takes the tax rate of the dish when the form does not show one', () => {
    const form = { name: 'Copia', categoryId: CAT, price: '28.00' };
    expect(createBody(form, null, { ...ITEM, tax_rate: decimal('0.08') }).tax_rate).toBe('0.08');
  });
});

describe('tax rates as decimal strings (#158)', () => {
  it('normRate drops trailing zeros without a float', () => {
    expect(normRate('0.1600')).toBe('0.16');
    expect(normRate('0.16')).toBe('0.16');
    expect(normRate('0.0000')).toBe('0');
    expect(normRate('0')).toBe('0');
    expect(normRate('1.0')).toBe('1');
  });
  it('ratePercent moves the point two places: 0.16 is 16, 0.075 is 7.5', () => {
    expect(ratePercent('0.16')).toBe('16');
    expect(ratePercent('0.08')).toBe('8');
    expect(ratePercent('0')).toBe('0');
    expect(ratePercent('0.075')).toBe('7.5');
    expect(ratePercent('0.1600')).toBe('16');
    expect(ratePercent('1.5')).toBe('150');
  });
  it('offers the restaurant default, 16 %, 8 % and 0 %, and any other rate a dish already has', () => {
    expect(taxChoices(null).map((c) => c.value)).toEqual(['', '0.16', '0.08', '0']);
    expect(taxChoices('0.1600').map((c) => c.value)).toEqual(['', '0.16', '0.08', '0']);
    expect(taxChoices('0.1').map((c) => c.value)).toEqual(['', '0.16', '0.08', '0', '0.1']);
  });
});

describe('station and tax on the form (#158)', () => {
  const base: ItemForm = { name: 'Taco de bistec', categoryId: CAT, price: '28' };
  const STATION = '44444444-4444-4444-8444-444444444444';
  const OTHER_STATION = '66666666-6666-4666-8666-666666666666';

  it('a form that does not carry them leaves them alone', () => {
    expect(updateBody(ITEM, base)).toBeNull();
  });
  it('sends a new tax rate and station on a create, and nothing when left on the defaults', () => {
    expect(createBody({ ...base, taxRate: '0.08', stationId: OTHER_STATION })).toEqual({
      name: 'Taco de bistec',
      category_id: CAT,
      price: 2800,
      tax_rate: '0.08',
      station_id: OTHER_STATION,
    });
    expect(createBody({ ...base, taxRate: '', stationId: '' })).toEqual({
      name: 'Taco de bistec',
      category_id: CAT,
      price: 2800,
    });
  });
  it('sends only the tax rate that changed; 0.1600 is the same as 0.16', () => {
    expect(updateBody(ITEM, { ...base, taxRate: '0.16' })).toBeNull();
    expect(
      updateBody({ ...ITEM, tax_rate: decimal('0.1600') }, { ...base, taxRate: '0.16' }),
    ).toBeNull();
    expect(updateBody(ITEM, { ...base, taxRate: '0' })).toEqual({ tax_rate: '0', version: 4 });
  });
  it('"like the restaurant" puts the rate back to the default with a null', () => {
    expect(updateBody(ITEM, { ...base, taxRate: '' })).toEqual({ tax_rate: null, version: 4 });
  });
  it('changes the station, and "no station" clears it with a null', () => {
    expect(updateBody(ITEM, { ...base, stationId: STATION })).toBeNull();
    expect(updateBody(ITEM, { ...base, stationId: OTHER_STATION })).toEqual({
      station_id: OTHER_STATION,
      version: 4,
    });
    expect(updateBody(ITEM, { ...base, stationId: '' })).toEqual({
      station_id: null,
      version: 4,
    });
    expect(updateBody({ ...ITEM, station_id: null }, { ...base, stationId: '' })).toBeNull();
  });
  it('a tax or station change is for the one location the form shows (location_id); others are not', () => {
    const LOC = '77777777-7777-4777-8777-777777777777';
    expect(updateBody(ITEM, { ...base, taxRate: '0' }, LOC)).toEqual({
      tax_rate: '0',
      location_id: LOC,
      version: 4,
    });
    expect(updateBody(ITEM, { ...base, stationId: '' }, LOC)).toEqual({
      station_id: null,
      location_id: LOC,
      version: 4,
    });
    // A price change alone is not scoped by this form.
    expect(updateBody(ITEM, { ...base, price: '30' }, LOC)).toEqual({ price: 3000, version: 4 });
    // A create never carries a location: that would make the dish belong to it alone, for good.
    expect(createBody({ ...base, stationId: STATION })).not.toHaveProperty('location_id');
    expect(createBody({ ...base, taxRate: '0.08' })).not.toHaveProperty('location_id');
  });
  it('after a conflict the person typed tax is kept and an untouched station is the new one', () => {
    const was = { ...base, taxRate: '0.16', stationId: STATION };
    const fresh: MenuItem = { ...ITEM, tax_rate: decimal('0.08'), station_id: OTHER_STATION };
    expect(mergeFresh(ITEM, fresh, { ...was, taxRate: '0' })).toEqual({
      ...was,
      price: '28.00', // "28" is the price it had, so it is the server's
      taxRate: '0',
      stationId: OTHER_STATION,
    });
  });
});

describe('the floor of an open-price dish (#750)', () => {
  const FISH: MenuItem = { ...ITEM, open_price: true, min_price: centavos(15000) };
  const base: ItemForm = { name: FISH.name, categoryId: CAT, price: '28.00', minPrice: '150.00' };

  it('starts the form with the floor in pesos, empty when there is none', () => {
    expect(formOf(FISH).minPrice).toBe('150.00');
    expect(formOf({ ...FISH, min_price: null }).minPrice).toBe('');
    expect(formOf(ITEM).minPrice).toBe('');
  });

  it('sends a floor only when it changed, null when it is emptied', () => {
    expect(updateBody(FISH, base)).toBeNull();
    expect(updateBody(FISH, { ...base, minPrice: '175.5' })).toEqual({
      min_price: 17550,
      version: 4,
    });
    expect(updateBody(FISH, { ...base, minPrice: '' })).toEqual({ min_price: null, version: 4 });
    expect(updateBody({ ...FISH, min_price: null }, { ...base, minPrice: '' })).toBeNull();
    expect(updateBody(FISH, { name: FISH.name, categoryId: CAT, price: '28.00' })).toBeNull();
  });

  it('names a floor that is not pesos above zero', () => {
    expect(validateItem({ ...base, minPrice: '150.00' })).toEqual({});
    expect(validateItem({ ...base, minPrice: '' })).toEqual({});
    for (const bad of ['0', '0.00', 'x', '1.234', '-5']) {
      expect(validateItem({ ...base, minPrice: bad })).toEqual({ minPrice: true });
    }
  });

  it('keeps what was typed, and takes the new floor of a field nobody touched', () => {
    const fresh = { ...FISH, min_price: centavos(20000), version: 5 };
    expect(mergeFresh(FISH, fresh, base).minPrice).toBe('200.00');
    expect(mergeFresh(FISH, fresh, { ...base, minPrice: '180' }).minPrice).toBe('180');
  });

  it('goes into a copy, unless it is emptied', () => {
    const copy = (minPrice: string) => createBody({ ...base, minPrice }, null, FISH);
    expect(copy('150.00')).toMatchObject({ open_price: true, min_price: 15000 });
    expect(copy('')).not.toHaveProperty('min_price');
  });
});
