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

describe('a take-out still held from the kitchen ("Programado", TM-2138)', () => {
  const held = renderToStaticMarkup(
    <CancelOrderSheet
      folio="A-0001"
      free={false}
      held
      dishesSent
      hadPayment={false}
      authority={authority}
      reasons={[{ code: 'customer_changed', label: 'Ya no lo quiere' }] as never}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

  it('says nothing left for the kitchen and that no PIN is needed', () => {
    expect(held).toContain('Todavía no ha salido a cocina. Se cancela sin PIN.');
    expect(held).not.toContain('Ya hay platillos en cocina');
  });

  it('asks only the reason: no "¿Ya se prepararon?", no manager, no PIN pad', () => {
    expect(held).toContain('Ya no lo quiere');
    expect(held).not.toContain('¿Ya se prepararon los platillos?');
    expect(held).not.toContain('Gerente que autoriza');
    expect(held).not.toContain('pos-void-pad');
  });
});
