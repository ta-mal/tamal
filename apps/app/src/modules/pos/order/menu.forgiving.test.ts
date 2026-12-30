import type { MenuItem, ModifierGroup } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { indexMenu, search } from './menu';

/** TM-2090: the menu search finds a dish typed the way it is said: joined, with one slip, by option. */

const dish = (name: string, extra: Partial<MenuItem> = {}): MenuItem =>
  ({ id: name, name, ...extra }) as MenuItem;

const SIZE = {
  id: 'size',
  name: 'Tamaño',
  min_select: 1,
  max_select: 1,
  options: [
    { id: 'o1', name: 'Chica' },
    { id: 'o2', name: 'Grande' },
  ],
} as unknown as ModifierGroup;

const MENU = [
  dish('Coca-Cola'),
  dish('Quesadilla de queso'),
  dish('Cerveza Corona'),
  dish('Agua de horchata', { modifier_group_ids: ['size'] }),
  dish('Taco al pastor'),
  dish('Guacamole con totopos'),
];

const GROUPS = { size: SIZE };
const found = (query: string): string[] =>
  search(indexMenu(MENU, GROUPS), query).map((i) => i.name);

describe('search: joined spelling', () => {
  it('"cocacola" finds "Coca-Cola"', () => {
    expect(found('cocacola')).toEqual(['Coca-Cola']);
  });
  it('a joined name with a de in it', () => {
    expect(found('aguadehorchata')).toEqual(['Agua de horchata']);
  });
});

describe('search: one slip in a word of 5 letters or more', () => {
  it('a missing letter', () => {
    expect(found('quesadila')).toEqual(['Quesadilla de queso']);
  });
  it('a wrong letter', () => {
    expect(found('cervesa')).toEqual(['Cerveza Corona']);
  });
  it('two letters swapped', () => {
    expect(found('guacamloe')).toEqual(['Guacamole con totopos']);
  });
  it('an extra letter and accents or capitals', () => {
    expect(found('HORCHATTA')).toEqual(['Agua de horchata']);
  });
  it('ranks after an exact or prefix match', () => {
    const index = indexMenu([dish('Cerveza clara'), dish('Cervesa vieja')], {});
    expect(search(index, 'cerveza').map((i) => i.name)).toEqual(['Cerveza clara', 'Cervesa vieja']);
  });
});

describe('search: no false matches on short words', () => {
  it('"tak" and "xyz" find nothing', () => {
    expect(found('tak')).toEqual([]);
    expect(found('xyz')).toEqual([]);
  });
  it('a slip in a 4-letter word is not forgiven', () => {
    expect(found('taca')).toEqual([]);
    expect(found('tacoz')).toEqual([]);
  });
  it('a slip never turns into a different dish ("queso" is not "quesa...")', () => {
    const index = indexMenu([dish('Quesadilla de flor'), dish('Carnitas')], {});
    expect(search(index, 'queso')).toEqual([]);
    expect(search(index, 'carne')).toEqual([]);
  });
  it('a joined spelling needs 5 letters ("deho" is not "agua de horchata")', () => {
    expect(found('deho')).toEqual([]);
    expect(found('aguad')).toEqual(['Agua de horchata']);
  });
  it('an option needs 3 letters, and an inactive option is ignored', () => {
    expect(found('horchata gr')).toEqual([]);
    const off = {
      size: { ...SIZE, options: [{ id: 'o1', name: 'Chica', is_active: false }] },
    } as unknown as Record<string, ModifierGroup>;
    expect(search(indexMenu(MENU, off), 'horchata chica')).toEqual([]);
  });
  it('two slips are not forgiven', () => {
    expect(found('quesidila')).toEqual([]);
  });
});

describe('search: option words', () => {
  it('"horchata chica" finds the dish by its option', () => {
    expect(found('horchata chica')).toEqual(['Agua de horchata']);
  });
  it('an option the dish does not have does not match', () => {
    expect(found('taco chica')).toEqual([]);
  });
  it('a dish without the groups loaded still searches by name', () => {
    expect(search(indexMenu(MENU), 'horchata').map((i) => i.name)).toEqual(['Agua de horchata']);
  });
});

describe('search: speed', () => {
  it('a 300-dish menu answers under 16 ms per keystroke, slips included', () => {
    const big = Array.from({ length: 300 }, (_, n) =>
      dish(`Platillo especial ${String(n)} de la casa`),
    );
    const index = indexMenu([...big, dish('Quesadilla de queso')], GROUPS);
    search(index, 'warm');
    const started = performance.now();
    for (let n = 0; n < 50; n++) search(index, 'quesadila quso');
    expect((performance.now() - started) / 50).toBeLessThan(16);
  });
});
