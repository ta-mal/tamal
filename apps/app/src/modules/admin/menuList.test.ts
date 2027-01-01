import { describe, expect, it } from 'vitest';
import { centavos, decimal, type MenuCategory, type MenuItem } from '@tamal/api-client';
import { findDishes, menuSections } from './menuList';

const category = (id: string, sort_order: number): MenuCategory => ({
  id,
  name: id,
  sort_order,
  version: 1,
});
const dish = (name: string, category_id: string, sort_order = 0): MenuItem => ({
  id: name,
  name,
  category_id,
  kind: 'dish',
  price: centavos(1000),
  tax_rate: decimal('0.16'),
  sort_order,
  version: 1,
});

describe('the menu as a printed one', () => {
  it('puts the categories in the tablet order and the dishes in their own', () => {
    const sections = menuSections(
      [dish('Volcán', 'Tacos', 2), dish('Agua', 'Bebidas'), dish('Suadero', 'Tacos', 1)],
      [category('Tacos', 2), category('Bebidas', 1), category('Vacía', 3)],
    );
    expect(sections.map((s) => [s.category?.name, s.dishes.map((d) => d.name)])).toEqual([
      ['Bebidas', ['Agua']],
      ['Tacos', ['Suadero', 'Volcán']],
    ]);
  });
  it('still shows a dish whose category is not known', () => {
    const [only] = menuSections([dish('Suelto', 'otra')], [category('Tacos', 1)]);
    expect(only).toMatchObject({ category: null, dishes: [{ name: 'Suelto' }] });
  });
  it('finds a dish without its accents or capitals', () => {
    const menu = [dish('Agua de limón', 'x'), dish('Café', 'x')];
    expect(findDishes(menu, ' LIMON ').map((d) => d.name)).toEqual(['Agua de limón']);
    expect(findDishes(menu, '')).toHaveLength(2);
  });
});
