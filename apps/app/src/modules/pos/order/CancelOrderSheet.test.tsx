import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Authority } from '../../../pin/authority';
import { CancelOrderSheet } from './CancelOrderSheet';

const authority = {
  managers: [],
  reopeners: [],
  priceApprovers: [],
  cashApprovers: [],
  soldOutApprovers: [],
  waitOf: () => Promise.resolve(0),
  ask: () => Promise.reject(new Error('not used')),
  waitOfAny: () => Promise.resolve(0),
  nextWaitOf: () => Promise.resolve(0),
  nextWaitOfAny: () => Promise.resolve(0),
  askAny: () => Promise.reject(new Error('not used')),
} as Authority;

const html = (dishesSent: boolean, hadPayment: boolean) =>
  renderToStaticMarkup(
    <CancelOrderSheet
      folio="A-0001"
      free={false}
      dishesSent={dishesSent}
      hadPayment={hadPayment}
      authority={authority}
      reasons={[]}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the cancel sheet says why a manager is needed (#1036)', () => {
  it('names the kitchen when a dish is still sent', () => {
    expect(html(true, false)).toContain('Ya hay platillos en cocina');
  });

  it('names the payment, not the kitchen, when nothing is sent but a payment was reversed', () => {
    const markup = html(false, true);
    expect(markup).toContain('Esta cuenta tuvo un cobro');
    expect(markup).not.toContain('platillos en cocina');
  });

  it('never claims a payment when the only reason is a dish sent and then voided', () => {
    const markup = html(false, false);
    expect(markup).toContain('Ya se mandaron platillos a cocina');
    expect(markup).not.toContain('cobro');
  });
});
