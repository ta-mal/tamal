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

const many = (line: Partial<OrderLine>, weightItems?: ReadonlySet<string>) =>
  renderToStaticMarkup(
    <VoidSheet
      line={{ id: 'l1', name: 'Arrachera', qty: '2', menu_item_id: 'm1', ...line } as OrderLine}
      authority={authority}
      canVoid={false}
      paid={false}
      reasons={[{ code: 'mistake', label: 'Error' }] as never}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
      {...(weightItems === undefined ? {} : { weightItems })}
    />,
  );

describe('whole kilos are never offered as a count (#1314, D16)', () => {
  it('a line of two units asks how many', () => {
    expect(many({})).toContain('¿Cuántos?');
  });

  it('2 kilos (the server writes 2.000 back as 2) voids whole: no count', () => {
    expect(many({ sold_by_weight: true })).not.toContain('¿Cuántos?');
  });

  it('an old line that does not say asks the menu', () => {
    expect(many({}, new Set(['m1']))).not.toContain('¿Cuántos?');
    expect(many({}, new Set(['other']))).toContain('¿Cuántos?');
  });
});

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

describe('Anular a dish of a take-out still held from the kitchen (TM-2138)', () => {
  const held = renderToStaticMarkup(
    <VoidSheet
      line={{ id: 'l1', name: 'Corona' } as OrderLine}
      authority={authority}
      canVoid={false}
      held
      paid={false}
      reasons={[{ code: 'customer_changed', label: 'Ya no lo quiere' }] as never}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

  it('says the kitchen does not have it and that no PIN is needed', () => {
    expect(held).toContain('Todavía no ha salido a cocina. Se anula sin PIN.');
    expect(held).not.toContain('Ya se envió a cocina');
  });

  it('asks only the reason: no "¿Ya se preparó?", no PIN pad', () => {
    expect(held).toContain('Ya no lo quiere');
    expect(held).not.toContain('¿Ya se preparó?');
    expect(held).not.toContain('pos-void-pad');
  });
});
