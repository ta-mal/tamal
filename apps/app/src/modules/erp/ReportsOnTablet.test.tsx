import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportsOnTablet } from './ReportsOnTablet';

describe('#1859 Reportes on the tablet points somewhere (waiter loop r59)', () => {
  it('says where the full reports will be and opens Ventas de hoy in one tap', () => {
    const markup = renderToStaticMarkup(<ReportsOnTablet onToday={() => undefined} />);
    expect(markup).toContain('Reportes completos: en Tamal web (próximamente).');
    expect(markup).toContain('Ver Ventas de hoy');
    expect(markup).not.toContain('todavía no existe');
  });

  it('offers no button to whoever cannot open Ventas de hoy', () => {
    const markup = renderToStaticMarkup(<ReportsOnTablet onToday={undefined} />);
    expect(markup).toContain('Reportes completos: en Tamal web (próximamente).');
    expect(markup).not.toContain('<button');
  });
});
