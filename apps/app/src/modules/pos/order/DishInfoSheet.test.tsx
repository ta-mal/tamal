import type { MenuItem } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DishInfo, DishInfoSheet } from './DishInfoSheet';

/** #1544: one tap on a dish's "i" shows what it has and its allergens; a dish the restaurant has
 * not filled in says so plainly and never reads as "free of". */

const item = (extra: Partial<MenuItem> = {}) =>
  ({ id: 'd1', name: 'Tacos al pastor', category_id: 'c', price: 6500, ...extra }) as MenuItem;

const sheet = (dish: MenuItem) =>
  renderToStaticMarkup(
    <DishInfoSheet item={dish} onAdd={() => undefined} onClose={() => undefined} />,
  );

describe('the dish info sheet', () => {
  it('shows what the dish has and its allergens in Spanish', () => {
    const html = sheet(
      item({ description: 'Tortilla de maíz y salsa macha', allergens: ['peanut', 'sesame'] }),
    );
    expect(html).toContain('Tortilla de maíz y salsa macha');
    expect(html).toContain('Cacahuate');
    expect(html).toContain('Ajonjolí');
    expect(html).not.toContain('Sin información de alérgenos');
  });

  it('says plainly when the restaurant has not given allergens', () => {
    const html = sheet(item({ description: 'Tortilla de maíz' }));
    expect(html).toContain('Sin información de alérgenos; pregunta en cocina.');
    expect(html).not.toMatch(/sin alérgenos|no contiene|libre de/i);
  });

  it('offers to add an available dish and not a sold-out one', () => {
    expect(sheet(item())).toContain('Agregar al pedido');
    expect(sheet(item({ is_available: false }))).not.toContain('Agregar al pedido');
  });
});

describe('the dish info block in the dish sheet', () => {
  it('shows nothing for a dish with no data at all but the allergen line', () => {
    const html = renderToStaticMarkup(<DishInfo item={item()} />);
    expect(html).toContain('Sin información de alérgenos; pregunta en cocina.');
  });

  it('always carries the "confírmalo en cocina" caution (review of #1548)', () => {
    const html = renderToStaticMarkup(<DishInfo item={item({ allergens: ['milk'] })} />);
    expect(html).toContain('Si es por una alergia, confírmalo en cocina.');
  });

  it('never shows an empty list for an allergen this app does not know (review of #1548)', () => {
    const html = renderToStaticMarkup(
      <DishInfo
        item={item({ allergens: ['lupin'] as unknown as NonNullable<MenuItem['allergens']> })}
      />,
    );
    expect(html).toContain('Otro alérgeno: pregunta en cocina');
  });
});
