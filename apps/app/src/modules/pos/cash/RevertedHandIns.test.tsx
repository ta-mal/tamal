import { centavos } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RevertedHandIns } from './RevertedHandIns';

describe('cash handed over of a reverted payment, on Caja (#1824)', () => {
  it('names the waiter and the amount, and what to do with it', () => {
    const html = renderToStaticMarkup(
      <RevertedHandIns rows={[{ staffId: 'a', name: 'Ana', amount: centavos(23000) }]} />,
    );
    expect(html).toContain('data-testid="cash-reverted-hand-in"');
    expect(html).toContain(
      'Ana entregó $230.00 de un cobro revertido: devuélvelo o regístralo como ajuste.',
    );
  });

  it('says "Un mesero" for one this tablet does not know, and nothing with no rows', () => {
    const html = renderToStaticMarkup(
      <RevertedHandIns rows={[{ staffId: 'b', name: null, amount: centavos(4500) }]} />,
    );
    expect(html).toContain('Un mesero entregó $45.00 de un cobro revertido');
    expect(renderToStaticMarkup(<RevertedHandIns rows={[]} />)).toBe('');
  });
});
