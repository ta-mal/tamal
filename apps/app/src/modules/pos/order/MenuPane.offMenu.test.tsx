import type { MenuItem } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Catalog } from '../../../local/queries';
import { NoResults } from './MenuPane';
import { indexMenu, menuSections, offMenuItemOf, search, topSellerItems } from './menu';

/** #1930 (proposed, "platillo-libre"): the hidden "Fuera de menú" item is never on the menu. */

const dish = (n: number, more: Partial<MenuItem> = {}) =>
  ({
    id: `d${String(n)}`,
    name: `Plato ${String(n)}`,
    category_id: 'c1',
    price: 1000,
    ...more,
  }) as MenuItem;
const FUERA = dish(9, { name: 'Fuera de menú', open_price: true, off_menu: true });
const MENU = [dish(1), dish(2), FUERA];

describe('the hidden off-menu item', () => {
  it('is never found by a search, not even by its own name', () => {
    expect(search(indexMenu(MENU), 'fuera')).toEqual([]);
    expect(search(indexMenu(MENU), 'plato').map((d) => d.id)).toEqual(['d1', 'd2']);
  });

  it('is never in "Lo más pedido", and the next dish takes its place', () => {
    expect(topSellerItems(['d9', 'd1'], MENU, 5).map((d) => d.id)).toEqual(['d1']);
  });

  it('is offered only while it is active', () => {
    expect(offMenuItemOf(MENU)?.id).toBe('d9');
    expect(offMenuItemOf([dish(1), { ...FUERA, is_active: false }])).toBeUndefined();
    expect(offMenuItemOf([dish(1)])).toBeUndefined();
  });
});

const catalog = (items: MenuItem[]): Catalog => ({
  sections: [{ id: 'c1', name: 'Tacos', items }],
  groups: {},
  weightItems: new Set(),
  topSellers: [],
});

describe('the categories of the menu pane', () => {
  it('hold no tile for the off-menu item and count only the real dishes', () => {
    const sections = menuSections(catalog(MENU).sections);
    expect(sections.map((s) => [s.name, s.items.map((d) => d.id)])).toEqual([
      ['Tacos', ['d1', 'd2']],
    ]);
  });

  it('drop a category that held only the off-menu item', () => {
    expect(menuSections([{ id: 'c2', name: 'Otros', items: [FUERA] }])).toEqual([]);
  });
});

describe('an empty search', () => {
  const html = (query: string, offered: boolean) =>
    renderToStaticMarkup(
      <NoResults query={query} offMenu={offered ? FUERA : undefined} onOffMenu={() => undefined} />,
    );

  it('offers to add what was typed, trimmed, as a primary button', () => {
    const markup = html('  quesadillas de flor ', true);
    expect(markup).toContain('Agregar «quesadillas de flor» fuera de menú');
    expect(markup).toMatch(/class="btn btn-primary[^"]*"/);
  });

  it('offers nothing where the catalog has no off-menu item', () => {
    expect(html('quesadillas', false)).not.toContain('fuera de menú');
  });
});
