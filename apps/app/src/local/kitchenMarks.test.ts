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

/** #1877 (proposed, "agotar-varios"): no recipe reaches the POS, so an ingredient is found in the
 * description the menu shows ("Con aguacate"), after the dishes whose name matches. */
const WITH_DESCRIPTIONS: MenuSection[] = [
  {
    id: 'entradas',
    name: 'Entradas',
    items: [
      {
        id: 'g',
        name: 'Guacamole con totopos',
        price: 9000,
        available: true,
        description: 'Aguacate Hass, cebolla y cilantro.',
      },
      {
        id: 'h',
        name: 'Tostada de ceviche',
        price: 8000,
        available: true,
        description: 'Pescado, limón y aguacate en cubos.',
      },
      {
        id: 'i',
        name: 'Sopa de lima',
        price: 7000,
        available: true,
        description: 'Caldo de pollo con lima.',
      },
      { id: 'j', name: 'Aguacate relleno', price: 9500, available: true },
    ],
  },
];

describe('an ingredient in the search (#1877)', () => {
  it('finds every dish whose description names it, the dishes named for it first', () => {
    expect(dishesMatching(WITH_DESCRIPTIONS, 'aguacate').map((d) => d.id)).toEqual(['j', 'g', 'h']);
  });

  it('forgives accents and plurals typed as a prefix', () => {
    expect(dishesMatching(WITH_DESCRIPTIONS, 'limon').map((d) => d.id)).toEqual(['h']);
  });

  it('every word typed must be somewhere in the name or the description', () => {
    expect(dishesMatching(WITH_DESCRIPTIONS, 'aguacate pollo')).toEqual([]);
    expect(dishesMatching(WITH_DESCRIPTIONS, 'ceviche aguacate').map((d) => d.id)).toEqual(['h']);
  });
});
