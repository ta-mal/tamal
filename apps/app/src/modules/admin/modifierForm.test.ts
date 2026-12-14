import { describe, expect, it } from 'vitest';
import { centavos, decimal, type MenuItem, type ModifierGroup } from '@tamal/api-client';
import { formOf, type ItemForm, mergeFresh, updateBody, createBody } from './menuForm';
import {
  blankOption,
  deltaToCents,
  formatDelta,
  type GroupForm,
  groupCreateBody,
  groupFormOf,
  groupUpdateBody,
  mergeFreshGroup,
  moveOption,
  validateGroup,
} from './modifierForm';

const CAT = '11111111-1111-4111-8111-111111111111';
const G1 = '55555555-5555-4555-8555-555555555555';
const G2 = '66666666-6666-4666-8666-666666666666';
const O1 = '77777777-7777-4777-8777-777777777771';
const O2 = '77777777-7777-4777-8777-777777777772';
const O3 = '77777777-7777-4777-8777-777777777773';
const ING = '88888888-8888-4888-8888-888888888888';

const GROUP: ModifierGroup = {
  id: G1,
  name: 'Extras',
  min_select: 0,
  max_select: 2,
  is_active: true,
  version: 3,
  options: [
    {
      id: O1,
      name: 'Queso',
      price_delta: centavos(1500),
      sort_order: 1,
      is_active: true,
      ingredient_effects: [{ ingredient_id: ING, qty_delta: decimal('30') }],
    },
    {
      id: O2,
      name: 'Sin cebolla',
      price_delta: centavos(0),
      sort_order: 2,
      is_active: true,
      ingredient_effects: [],
    },
    {
      id: O3,
      name: 'Viejo',
      price_delta: centavos(100),
      sort_order: 3,
      is_active: false,
      ingredient_effects: [],
    },
  ],
};

function form(over: Partial<GroupForm> = {}): GroupForm {
  return { ...groupFormOf(GROUP), ...over };
}

describe('deltaToCents', () => {
  it('reads an extra charge, a discount and "free" into integer centavos', () => {
    expect(deltaToCents('15')).toBe(1500);
    expect(deltaToCents('+15.50')).toBe(1550);
    expect(deltaToCents('-5')).toBe(-500);
    expect(deltaToCents('-0.29')).toBe(-29);
    expect(deltaToCents('')).toBe(0);
    expect(deltaToCents('  ')).toBe(0);
  });
  it('never goes through a float', () => {
    expect(deltaToCents('19.99')).toBe(1999);
    expect(deltaToCents('-1.15')).toBe(-115);
  });
  it('refuses words, a third decimal, a double sign and a lone sign', () => {
    for (const bad of ['x', '1.234', '--5', '+-5', '-', '+', '1,2,3', '5-']) {
      expect(deltaToCents(bad), bad).toBeNull();
    }
  });
});

describe('formatDelta', () => {
  it('shows what the option adds or takes off', () => {
    expect(formatDelta(1500)).toBe('+$15.00');
    expect(formatDelta(-250)).toBe('-$2.50');
    expect(formatDelta(0)).toBe('Sin costo');
  });
});

describe('groupFormOf', () => {
  it('lists the active options in their order, in pesos, and leaves the archived one out', () => {
    const f = groupFormOf(GROUP);
    expect(f.name).toBe('Extras');
    expect(f.min).toBe('0');
    expect(f.max).toBe('2');
    expect(f.options.map((o) => [o.id, o.name, o.price])).toEqual([
      [O1, 'Queso', '15.00'],
      [O2, 'Sin cebolla', '0.00'],
    ]);
  });
  it('writes a discount with its sign', () => {
    const f = groupFormOf({
      ...GROUP,
      options: GROUP.options.slice(0, 1).map((o) => ({ ...o, price_delta: centavos(-250) })),
    });
    expect(f.options.map((o) => o.price)).toEqual(['-2.50']);
  });
});

describe('validateGroup', () => {
  it('accepts a group read from the server', () => {
    expect(validateGroup(form())).toEqual({});
  });
  it('wants a name and at least one named option', () => {
    expect(validateGroup(form({ name: '  ' }))).toMatchObject({ name: true });
    expect(validateGroup(form({ options: [blankOption('a')] }))).toMatchObject({ options: true });
  });
  it('ignores a row left empty and flags a price without a name or a bad price', () => {
    const base = form().options;
    expect(validateGroup(form({ options: [...base, blankOption('z')] }))).toEqual({});
    const noName = { ...blankOption('n'), price: '5' };
    expect(validateGroup(form({ options: [...base, noName] }))).toEqual({ rows: ['n'] });
    const badPrice = { ...blankOption('p'), name: 'Mal', price: '1.234' };
    expect(validateGroup(form({ options: [...base, badPrice] }))).toEqual({ rows: ['p'] });
  });
  it('wants whole numbers, a maximum of at least 1 and a minimum that is no more than it', () => {
    expect(validateGroup(form({ max: '0' }))).toMatchObject({ max: true });
    expect(validateGroup(form({ max: 'x' }))).toMatchObject({ max: true });
    expect(validateGroup(form({ min: '-1' }))).toMatchObject({ min: true });
    expect(validateGroup(form({ min: '3', max: '2' }))).toMatchObject({ min: true });
  });
  it('wants a maximum that is no more than the options there are (the API refuses it)', () => {
    expect(validateGroup(form({ max: '3' }))).toEqual({ max: true });
    expect(validateGroup(form({ max: '2' }))).toEqual({});
  });
  it('wants no more required choices than options there are', () => {
    expect(validateGroup(form({ min: '2', max: '2' }))).toEqual({});
    expect(validateGroup(form({ min: '3', max: '3' }))).toMatchObject({ min: true });
  });
});

describe('groupCreateBody', () => {
  it('sends integer centavos, the order of the rows and no blank row', () => {
    const body = groupCreateBody({
      name: ' Salsas ',
      min: '1',
      max: '1',
      options: [
        { ...blankOption('a'), name: 'Verde', price: '' },
        blankOption('b'),
        { ...blankOption('c'), name: 'Roja', price: '5.5' },
      ],
    });
    expect(body).toEqual({
      name: 'Salsas',
      min_select: 1,
      max_select: 1,
      options: [
        { name: 'Verde', price_delta: 0, sort_order: 1 },
        { name: 'Roja', price_delta: 550, sort_order: 2 },
      ],
    });
  });
});

describe('groupUpdateBody', () => {
  it('is null when nothing changed', () => {
    expect(groupUpdateBody(GROUP, form())).toBeNull();
  });
  it('sends only the changed field and the version it was read at', () => {
    expect(groupUpdateBody(GROUP, form({ name: 'Más extras' }))).toEqual({
      name: 'Más extras',
      version: 3,
    });
    expect(groupUpdateBody(GROUP, form({ max: '3' }))).toEqual({ max_select: 3, version: 3 });
  });
  it('sends the full list of options when one changes, keeping ids and recipe effects', () => {
    const options = form().options.map((o) => (o.id === O2 ? { ...o, price: '2' } : o));
    const body = groupUpdateBody(GROUP, form({ options }));
    expect(body?.options).toEqual([
      {
        id: O1,
        name: 'Queso',
        price_delta: 1500,
        sort_order: 1,
        is_active: true,
        ingredient_effects: [{ ingredient_id: ING, qty_delta: '30' }],
      },
      {
        id: O2,
        name: 'Sin cebolla',
        price_delta: 200,
        sort_order: 2,
        is_active: true,
        ingredient_effects: [],
      },
    ]);
    expect(body?.version).toBe(3);
  });
  it('adds a new option with no id and leaves a removed one out of the list', () => {
    const kept = form().options.filter((o) => o.id !== O2);
    const body = groupUpdateBody(
      GROUP,
      form({ options: [...kept, { ...blankOption('n'), name: 'Aguacate', price: '20' }] }),
    );
    expect(body?.options?.map((o) => [o.id ?? null, o.name, o.price_delta, o.sort_order])).toEqual([
      [O1, 'Queso', 1500, 1],
      [null, 'Aguacate', 2000, 2],
    ]);
  });
  it('sends a new order of the options', () => {
    const body = groupUpdateBody(GROUP, form({ options: moveOption(form().options, 1, -1) }));
    expect(body?.options?.map((o) => [o.id, o.sort_order])).toEqual([
      [O2, 1],
      [O1, 2],
    ]);
  });
});

describe('moveOption', () => {
  it('moves a row up or down and stays put at the ends', () => {
    const rows = form().options;
    expect(moveOption(rows, 1, -1).map((o) => o.id)).toEqual([O2, O1]);
    expect(moveOption(rows, 0, -1)).toBe(rows);
    expect(moveOption(rows, 1, 1)).toBe(rows);
  });
});

describe('mergeFreshGroup', () => {
  it('keeps what the person typed and takes the other changes for what they did not touch', () => {
    const fresh: ModifierGroup = { ...GROUP, name: 'Extras (otro)', max_select: 4, version: 4 };
    const typed = form({ min: '1' });
    expect(mergeFreshGroup(GROUP, fresh, typed)).toMatchObject({
      name: 'Extras (otro)',
      min: '1',
      max: '4',
    });
  });
  it('keeps the typed options when the person changed them, else takes the fresh ones', () => {
    const fresh: ModifierGroup = {
      ...GROUP,
      options: GROUP.options.slice(0, 1).map((o) => ({ ...o, name: 'Queso gouda' })),
      version: 4,
    };
    const typedOptions = form().options.map((o) => (o.id === O1 ? { ...o, price: '17' } : o));
    expect(mergeFreshGroup(GROUP, fresh, form({ options: typedOptions })).options).toEqual(
      typedOptions,
    );
    expect(mergeFreshGroup(GROUP, fresh, form()).options.map((o) => o.name)).toEqual([
      'Queso gouda',
    ]);
  });
});

// Attaching groups to a dish ---------------------------------------------------------------

const ITEM: MenuItem = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Taco',
  category_id: CAT,
  kind: 'dish',
  price: centavos(2800),
  tax_rate: decimal('0.16'),
  modifier_group_ids: [G1, G2],
  sort_order: 1,
  is_active: true,
  is_available: true,
  open_price: false,
  sold_by_weight: false,
  version: 2,
};

describe('a dish and its modifier groups', () => {
  const same: ItemForm = { ...formOf(ITEM) };
  it('starts with the groups the dish has, in their order', () => {
    expect(formOf(ITEM).groupIds).toEqual([G1, G2]);
  });
  it('sends the full list, in order, only when it changed', () => {
    expect(updateBody(ITEM, same)).toBeNull();
    expect(updateBody(ITEM, { ...same, groupIds: [G1] })).toEqual({
      modifier_group_ids: [G1],
      version: 2,
    });
    expect(updateBody(ITEM, { ...same, groupIds: [G2, G1] })).toEqual({
      modifier_group_ids: [G2, G1],
      version: 2,
    });
    expect(updateBody(ITEM, { ...same, groupIds: [] })).toEqual({
      modifier_group_ids: [],
      version: 2,
    });
  });
  it('a new dish carries the groups picked', () => {
    expect(createBody({ name: 'Agua', categoryId: CAT, price: '20', groupIds: [G2] })).toEqual({
      name: 'Agua',
      category_id: CAT,
      price: 2000,
      modifier_group_ids: [G2],
    });
    expect(createBody({ name: 'Agua', categoryId: CAT, price: '20' })).not.toHaveProperty(
      'modifier_group_ids',
    );
  });
  it('after a conflict the groups typed are kept, the other changes taken otherwise', () => {
    const fresh: MenuItem = { ...ITEM, modifier_group_ids: [G1], version: 3 };
    expect(mergeFresh(ITEM, fresh, { ...same, groupIds: [G2, G1] }).groupIds).toEqual([G2, G1]);
    expect(mergeFresh(ITEM, fresh, same).groupIds).toEqual([G1]);
  });
});
