import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TopDishes } from './TopDishes';

describe('#1859 Lo más vendido hoy, the block', () => {
  it('says what refunds took out even when every dish sold was given back', () => {
    const markup = renderToStaticMarkup(
      <TopDishes view={{ top: [], all: [], more: 0, sum: 0, refunds: 3000 }} />,
    );
    expect(markup).toContain('No incluye $30.00 de platillos devueltos.');
    expect(markup).not.toContain('Todavía no se vende nada hoy.');
  });

  it('says nothing was sold on an empty day, and that it could not read the dishes', () => {
    const empty = renderToStaticMarkup(
      <TopDishes view={{ top: [], all: [], more: 0, sum: 0, refunds: 0 }} />,
    );
    expect(empty).toContain('Todavía no se vende nada hoy.');
    expect(renderToStaticMarkup(<TopDishes view={null} />)).toContain(
      'No se pudo leer lo más vendido.',
    );
  });
});
