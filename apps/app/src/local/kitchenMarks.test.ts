import { describe, expect, it } from 'vitest';
import { dishesMatching, soldOutDishes } from './kitchenMarks';
import type { MenuSection } from './queries';

/** #1664: what Cocina's "Agotar" and "Agotados" list from the tablet's menu. */

const MENU: MenuSection[] = [
  {
    id: 'tacos',
    name: 'Tacos',
    items: [
      { id: 'a', name: 'Gringa de pastor', price: 6500, available: true },
      { id: 'b', name: 'Taco de bistec', price: 3000, available: false },
      { id: 'c', name: 'Costra de taco', price: 5000, available: true },
    ],
  },
  {
    id: 'bebidas',
    name: 'Bebidas',
    items: [{ id: 'd', name: 'Agua de piña', price: 3500, available: false }],
  },
];

describe('the dishes Cocina lists', () => {
  it('Agotados: every sold-out dish, in the menu order', () => {
    expect(soldOutDishes(MENU).map((d) => d.name)).toEqual(['Taco de bistec', 'Agua de piña']);
  });

  it('a search forgives accents and puts the dishes a word starts with first', () => {
    expect(dishesMatching(MENU, 'pina').map((d) => d.id)).toEqual(['d']);
    expect(dishesMatching(MENU, 'tac').map((d) => d.id)).toEqual(['b', 'c']);
    expect(dishesMatching(MENU, 'aco').map((d) => d.id)).toEqual(['b', 'c']);
    expect(dishesMatching(MENU, 'gringa pas').map((d) => d.id)).toEqual(['a']);
  });

  it('a blank search lists nothing: the screen shows a category', () => {
    expect(dishesMatching(MENU, '  ')).toEqual([]);
  });
});
