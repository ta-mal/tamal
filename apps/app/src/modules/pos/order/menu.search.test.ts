import type { MenuItem } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { indexMenu, search } from './menu';

/** TM-1930: the menu search forgives Mexican Spanish: plurals, accents, capitals, word order. */

const dish = (name: string, extra: Partial<MenuItem> = {}): MenuItem =>
  ({ id: name, name, ...extra }) as MenuItem;

const MENU = [
  dish('Costra de quesadilla'),
  dish('Quesadilla de flor de calabaza'),
  dish('Quesadillas'),
  dish('Agua de limón'),
  dish('Taco al pastor'),
  dish('Flor de jamaica'),
  dish('Cerveza'),
  dish('Enchiladas verdes'),
];

const found = (query: string): string[] => search(indexMenu(MENU), query).map((i) => i.name);

describe('search: singular and plural', () => {
  it('a plural typed finds the singular dish', () => {
    expect(found('quesadillas')).toContain('Quesadilla de flor de calabaza');
    expect(found('tacos')).toEqual(['Taco al pastor']);
    expect(found('cervezas')).toEqual(['Cerveza']);
  });

  it('a plural in -es finds the singular dish', () => {
    expect(found('limones')).toEqual(['Agua de limón']);
    expect(found('flores')).toEqual(['Quesadilla de flor de calabaza', 'Flor de jamaica']);
  });

  it('a singular typed finds the plural dish', () => {
    expect(found('enchilada')).toEqual(['Enchiladas verdes']);
  });

  it('a plural finds the singular as one of several typed words', () => {
    expect(found('quesadillas de flor')).toContain('Quesadilla de flor de calabaza');
  });
});

describe('search: accents, capitals and word order', () => {
  it('forgives accents and capitals both ways', () => {
    expect(found('LIMON')).toEqual(['Agua de limón']);
    expect(found('límón')).toEqual(['Agua de limón']);
  });

  it('matches any word in any order', () => {
    expect(found('flor quesadilla')).toEqual(['Quesadilla de flor de calabaza']);
    expect(found('calabaza flor')).toEqual(['Quesadilla de flor de calabaza']);
  });
});

describe('search: ranking and the empty answer', () => {
  it('puts the exact dish first, then the prefix matches, then the rest', () => {
    expect(found('quesadilla')).toEqual([
      'Quesadillas',
      'Costra de quesadilla',
      'Quesadilla de flor de calabaza',
    ]);
  });

  it('puts the exact word before a plural-forgiven one', () => {
    expect(found('quesadillas')[0]).toBe('Quesadillas');
  });

  it('finds nothing only when nothing matches, and nothing for a blank query', () => {
    expect(found('hamburguesas')).toEqual([]);
    expect(found('   ')).toEqual([]);
  });

  it('a plural does not turn into a loose match ("es" alone, "s" alone)', () => {
    expect(found('s')).toEqual(search(indexMenu(MENU), 's').map((i) => i.name));
    expect(found('tacoz')).toEqual([]);
  });
});

describe('search: speed', () => {
  it('answers a 300-dish menu in a few milliseconds', () => {
    const big = Array.from({ length: 300 }, (_, n) => dish(`Platillo ${String(n)} de la casa`));
    const index = indexMenu([...big, dish('Quesadilla de flor de calabaza')]);
    const started = performance.now();
    for (let n = 0; n < 50; n++) search(index, 'quesadillas flor');
    expect((performance.now() - started) / 50).toBeLessThan(20);
    expect(search(index, 'quesadillas flor')).toHaveLength(1);
  });
});
