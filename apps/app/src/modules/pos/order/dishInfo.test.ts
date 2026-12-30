import type { MenuItem } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { emptySearchText, isAllergenQuery } from './dishInfo';
import { indexMenu, search } from './menu';

/** #1544: a waiter asked "¿trae cacahuate?" finds the dishes that say so, and an empty search
 * for an allergen never reads as a spelling mistake. */

const item = (id: string, name: string, extra: Partial<MenuItem> = {}) =>
  ({ id, name, category_id: 'c', price: 5000, ...extra }) as unknown as MenuItem;

const menu = [
  item('1', 'Tacos al pastor', {
    description: 'Tortilla de maíz, cerdo al pastor, piña. Con salsa macha.',
    allergens: ['peanut', 'sesame'],
  }),
  item('2', 'Mole poblano', { description: 'Pollo en mole con cacahuate y chocolate' }),
  item('3', 'Cacahuates japoneses'),
  item('4', 'Agua de horchata', { description: 'Arroz, leche y canela', allergens: ['milk'] }),
  item('5', 'Guacamole con totopos'),
];
const names = (query: string) => search(indexMenu(menu), query).map((found) => found.name);

describe('search reads what a dish has', () => {
  it('finds "cacahuate" by allergen and by description, name matches first', () => {
    expect(names('cacahuate')).toEqual(['Cacahuates japoneses', 'Tacos al pastor', 'Mole poblano']);
  });

  it('forgives accents and finds an allergen by another of its words', () => {
    expect(names('ajonjolí')).toEqual(['Tacos al pastor']);
    expect(names('lacteos')).toEqual(['Agua de horchata']);
    expect(names('pina')).toEqual(['Tacos al pastor']);
  });

  it('finds a description by another word of the allergen it names (review of #1548)', () => {
    const told = [
      item('6', 'Pastel de la casa', { description: 'Bizcocho con nueces' }),
      item('7', 'Coctel', { description: 'Coctel de camarón' }),
      item('8', 'Mantecadas', { description: 'Mantequilla y azúcar' }),
    ];
    const find = (query: string) => search(indexMenu(told), query).map((found) => found.name);
    expect(find('nuez')).toEqual(['Pastel de la casa']);
    expect(find('camarones')).toEqual(['Coctel']);
    expect(find('mani')).toEqual([]);
  });

  it('keeps the name search as it was', () => {
    expect(names('mole')).toEqual(['Mole poblano', 'Guacamole con totopos']);
    expect(names('taco pastor')).toEqual(['Tacos al pastor']);
  });
});

describe('the empty search', () => {
  it('never tells a waiter to check the spelling of an allergen', () => {
    for (const query of ['cacahuate', 'Nuez', 'gluten', 'mariscos', 'ajonjoli']) {
      expect(isAllergenQuery(query)).toBe(true);
      const { title, body } = emptySearchText(query);
      expect(`${title} ${body}`).not.toMatch(/escrito|menos letras|No encontré/i);
      expect(body).toMatch(/pregunta en cocina/i);
    }
  });

  it('keeps the spelling hint for a dish name', () => {
    expect(isAllergenQuery('tcos')).toBe(false);
    expect(isAllergenQuery('manitas')).toBe(false);
    expect(isAllergenQuery('mostazas')).toBe(true);
    expect(emptySearchText('tcos').body).toMatch(/menos letras/);
  });
});
