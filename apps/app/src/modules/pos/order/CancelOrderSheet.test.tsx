import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Authority } from '../../../pin/authority';
import { CancelOrderSheet } from './CancelOrderSheet';

const authority = {
  managers: [],
  reopeners: [],
  priceApprovers: [],
  cashApprovers: [],
  waitOf: () => Promise.resolve(0),
  ask: () => Promise.reject(new Error('not used')),
} as Authority;

const html = (dishesSent: boolean) =>
  renderToStaticMarkup(
    <CancelOrderSheet
      folio="A-0001"
      free={false}
      dishesSent={dishesSent}
      authority={authority}
      reasons={[]}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the cancel sheet says why a manager is needed (#1036)', () => {
  it('names the kitchen when a dish was sent', () => {
    expect(html(true)).toContain('Ya hay platillos en cocina');
  });

  it('names the payment, not the kitchen, when nothing was sent but a payment was reversed', () => {
    const markup = html(false);
    expect(markup).toContain('Esta cuenta tuvo un cobro');
    expect(markup).not.toContain('platillos en cocina');
  });
});
