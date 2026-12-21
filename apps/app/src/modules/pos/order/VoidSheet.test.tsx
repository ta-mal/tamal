import type { OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Authority } from '../../../pin/authority';
import { VoidSheet } from './VoidSheet';

const authority = {
  managers: [{ id: 'm1', display_name: 'Marisol', pin: { digits: 4 } }],
  reopeners: [],
  priceApprovers: [],
  cashApprovers: [],
  waitOf: () => Promise.resolve(0),
  ask: () => Promise.reject(new Error('not used')),
  waitOfAny: () => Promise.resolve(0),
  askAny: () => Promise.reject(new Error('not used')),
} as unknown as Authority;

const html = (paid: boolean) =>
  renderToStaticMarkup(
    <VoidSheet
      line={{ id: 'l1', name: 'Taco' } as OrderLine}
      authority={authority}
      canVoid={false}
      paid={paid}
      reasons={[{ code: 'mistake', label: 'Error' }] as never}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the void sheet of a dish whose check was paid (#1280)', () => {
  it('says so first, with what to do, and asks for no reason and no PIN', () => {
    const markup = html(true);
    expect(markup).toContain('Esta cuenta ya tiene un cobro');
    expect(markup).toContain('revertir el cobro primero');
    expect(markup).not.toContain('pos-void-pad');
    expect(markup).not.toContain('role="radio"');
  });

  it('asks the usual questions and the PIN when the void is allowed', () => {
    const markup = html(false);
    expect(markup).not.toContain('Esta cuenta ya tiene un cobro');
    expect(markup).toContain('pos-void-pad');
  });
});
