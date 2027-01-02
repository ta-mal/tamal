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

describe('the quick void sheet (#2049)', () => {
  const quick = (until: number) =>
    renderToStaticMarkup(
      <VoidSheet
        line={{ id: 'l1', name: 'Cerveza Victoria', qty: '1' } as OrderLine}
        authority={authority}
        canVoid={false}
        paid={false}
        reasons={[{ code: 'wrong_item', label: 'Se capturó mal' }] as never}
        quickUntil={until}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );

  it('inside the window: says no PIN is needed, asks no "¿Ya se preparó?", shows no pad', () => {
    const markup = quick(Date.now() + 60_000);
    expect(markup).toContain(
      'Se envió hace menos de 90 segundos y cocina no la ha empezado. No hace falta PIN.',
    );
    expect(markup).not.toContain('¿Ya se preparó?');
    expect(markup).not.toContain('pos-void-pad');
    expect(markup).toContain('Se capturó mal');
  });

  it('after the window: today flow, prepared question and PIN pad', () => {
    const markup = quick(Date.now() - 1);
    expect(markup).toContain('¿Ya se preparó?');
    expect(markup).toContain('pos-void-pad');
    expect(markup).not.toContain('No hace falta PIN');
  });

  // A sold-out dish (#1903) swapped or taken off inside the window: "Se acabó" comes chosen, so
  // one confirm voids it, never a second tap on the chip already chosen.
  const soldOut = (until: number) =>
    renderToStaticMarkup(
      <VoidSheet
        line={{ id: 'l1', name: 'Pozole', qty: '1' } as OrderLine}
        authority={authority}
        canVoid={false}
        paid={false}
        reasons={
          [
            { code: 'wrong_item', label: 'Se capturó mal' },
            { code: 'out_of_stock', label: 'Se acabó' },
          ] as never
        }
        quickUntil={until}
        preset={{ reasonCode: 'out_of_stock', prepared: false }}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );

  it('a sold-out dish inside the window: "Se acabó" chosen and one confirm, no PIN', () => {
    const markup = soldOut(Date.now() + 60_000);
    expect(markup).toContain('No hace falta PIN');
    expect(markup).toContain('data-testid="void-confirm"');
    expect(markup).not.toContain('pos-void-pad');
  });

  it('a sold-out dish after the window: the PIN pad, no confirm of its own', () => {
    const markup = soldOut(Date.now() - 1);
    expect(markup).toContain('pos-void-pad');
    expect(markup).not.toContain('data-testid="void-confirm"');
  });
});
