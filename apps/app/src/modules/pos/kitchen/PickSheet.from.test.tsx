import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MenuSection } from '../../../local/queries';
import { PickSheet } from './PickSheet';

const entry = (id: string, available: boolean) => ({
  id,
  name: `Platillo ${id}`,
  price: 100,
  available,
});
const menu: MenuSection[] = [
  { id: 's1', name: 'Tacos', items: [entry('a', true), entry('b', false), entry('c', true)] },
];
const html = (ids: string[]) =>
  renderToStaticMarkup(
    <PickSheet
      menu={menu}
      stationId=""
      cutoff="5:00"
      problem={null}
      from={{ ids, ingredient: 'Aguacate' }}
      onClose={() => undefined}
      onConfirm={() => Promise.resolve([])}
    />,
  );

describe('Agotar opened from an alert (TM-2289)', () => {
  it('lists only the alert’s dishes, ticked, with no search and no categories', () => {
    const page = html(['a', 'b']);
    expect(page).toContain('Los platillos que llevan Aguacate.');
    expect(page).toContain('Agotar 1 platillo'); // "a" ticked; "b" is already out
    expect(page).toContain('Platillo a');
    expect(page).toContain('Platillo b');
    expect(page).not.toContain('Platillo c');
    expect(page).not.toContain('type="search"');
    expect(page).not.toContain('Categorías');
  });

  it('says so when every dish of the alert went out meanwhile', () => {
    const page = html(['b']);
    expect(page).toContain('Ya no queda ningún platillo a la venta con este insumo.');
    expect(page).toContain('Elige los platillos que se acabaron');
  });
});
