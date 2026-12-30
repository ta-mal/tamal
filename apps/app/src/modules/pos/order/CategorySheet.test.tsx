import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CategorySheet } from './CategorySheet';

/** TM-2211: the "Todas" sheet lists every category, so one tap reaches any of them. */

const tabs = [
  { id: 'top', name: 'Lo más pedido', count: 6 },
  { id: 'c1', name: 'Tacos', count: 12 },
  { id: 'c2', name: 'Cocteles', count: 1 },
];

const html = (chosen: string) =>
  renderToStaticMarkup(
    <CategorySheet
      tabs={tabs}
      chosen={chosen}
      onPick={() => undefined}
      onClose={() => undefined}
    />,
  );

describe('the Todas sheet', () => {
  it('names every category with its dish count, in the tabs order', () => {
    const out = html('c1');
    expect(out).toContain('Categorías');
    expect(out.indexOf('Lo más pedido')).toBeLessThan(out.indexOf('Tacos'));
    expect(out.indexOf('Tacos')).toBeLessThan(out.indexOf('Cocteles'));
    expect(out).toContain('<small>12</small>');
  });

  it('marks the chosen category and no other', () => {
    const out = html('c2');
    expect(out.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(out).toMatch(/aria-pressed="true"[^>]*>Cocteles/);
  });
});
