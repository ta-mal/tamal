import type { MenuItem } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { MenuEntry, MenuSection } from '../../../local/queries';
import { agotableDishes } from '../../../local/kitchenMarks';
import { maySoldOut, soldOutRowMeta } from './agotarFromAlert';

const entry = (id: string, available = true): MenuEntry => ({
  id,
  name: `Platillo ${id}`,
  price: 100,
  available,
});
const menu: MenuSection[] = [
  { id: 's1', name: 'Tacos', items: [entry('a'), entry('b', false)] },
  { id: 's2', name: 'Tortas', items: [entry('c'), entry('d')] },
];

describe('the dishes "Agotar platillos con ..." ticks (TM-2289)', () => {
  it('are the alert’s dishes still on sale on this tablet, in the menu’s order', () => {
    expect(agotableDishes(menu, ['d', 'a', 'b', 'zz']).map((d) => d.id)).toEqual(['a', 'd']);
  });

  it('are none while the menu is not read, or when none of them is on the menu', () => {
    expect(agotableDishes(null, ['a'])).toEqual([]);
    expect(agotableDishes(menu, [])).toEqual([]);
    expect(agotableDishes(menu, ['b'])).toEqual([]); // already agotado
  });
});

describe('who sees the button (TM-2289)', () => {
  const pin = { token: 't' } as never;
  it('needs a PIN session that holds pos.sold_out, as Cocina’s Agotar does', () => {
    expect(maySoldOut({ permissions: ['pos.sold_out'], pinSession: pin })).toBe(true);
    expect(maySoldOut({ permissions: ['pos.sold_out'] })).toBe(false);
    expect(maySoldOut({ permissions: ['pos.pay'], pinSession: pin })).toBe(false);
    expect(maySoldOut(null)).toBe(false);
  });
});

describe('a row of "Agotados ahora" says it as Cocina’s list does (TM-2289)', () => {
  const ZONE = 'America/Mexico_City';
  const NOW = Date.parse('2026-12-28T20:40:00Z'); // 14:40 in Mexico City
  const names = new Map([['m1', 'Marisol']]);
  const out = (sold_out: MenuItem['sold_out']) => ({ sold_out }) as MenuItem;

  it('names who, when and "por hoy"', () => {
    const since = '2026-12-28T20:32:00Z';
    const ends_at = '2026-12-29T11:00:00Z';
    expect(soldOutRowMeta(out({ by: 'm1', since, ends_at }), names, ZONE, NOW)).toBe(
      'Marisol · 14:32 · por hoy',
    );
    expect(soldOutRowMeta(out({ by: 'm1', since, ends_at: null }), names, ZONE, NOW)).toBe(
      'Marisol · 14:32 · hasta que lo quiten',
    );
  });

  it('leaves out a person it cannot name', () => {
    const since = '2026-12-28T20:32:00Z';
    expect(soldOutRowMeta(out({ by: 'zz', since, ends_at: null }), names, ZONE, NOW)).toBe(
      '14:32 · hasta que lo quiten',
    );
  });
});
