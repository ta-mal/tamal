import type { OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Authority } from '../../../pin/authority';
import { VoidSheet } from './VoidSheet';

/**
 * #1903 (proposed, recommended default "avisar-meseros"): "Quitar" on a sent dish that ran out
 * opens the usual void sheet with "Se acabó", "No, no se preparó" and every unit chosen. A waiter
 * still needs a manager's PIN (the void rules do not change); a person who may void taps once.
 */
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

const REASONS = [
  { code: 'wrong_item', label: 'Se capturó mal' },
  { code: 'out_of_stock', label: 'Se acabó' },
];

const html = (canVoid: boolean, preset?: { reasonCode: string; prepared: boolean }) =>
  renderToStaticMarkup(
    <VoidSheet
      line={{ id: 'l1', name: 'Pozole', qty: '4', menu_item_id: 'm1' } as OrderLine}
      authority={authority}
      canVoid={canVoid}
      paid={false}
      reasons={REASONS}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
      preset={preset}
    />,
  );

const OUT = { reasonCode: 'out_of_stock', prepared: false };

describe('the void sheet of a sent dish that ran out (#1903)', () => {
  it('comes with "Se acabó", "No, no se preparó" and every unit chosen', () => {
    const markup = html(false, OUT);
    expect(markup).toMatch(/aria-checked="true"[^>]*>Se acabó</);
    expect(markup).toMatch(/aria-checked="true"[^>]*>No, no se preparó</);
    expect(markup).toMatch(/aria-checked="true"[^>]*>Todos \(4\)</);
    expect(markup).toContain('Se anulan 4 de 4');
  });

  it('a waiter still gets the manager PIN pad, with no confirm of her own', () => {
    const markup = html(false, OUT);
    expect(markup).toContain('pos-void-pad');
    expect(markup).not.toContain('void-confirm');
  });

  it('a person who may void confirms with one tap', () => {
    const markup = html(true, OUT);
    expect(markup).toContain('data-testid="void-confirm"');
    expect(markup).toContain('Quitar de la cuenta');
    expect(markup).not.toContain('pos-void-pad');
  });

  it('a reason the location does not have is left for the person to pick', () => {
    const markup = html(true, { reasonCode: 'agotado', prepared: false });
    expect(markup).not.toMatch(/aria-checked="true"[^>]*>Se acabó</);
    expect(markup).not.toContain('void-confirm');
  });

  it('without a preset nothing comes chosen, as before', () => {
    const markup = html(false);
    expect(markup).not.toMatch(/aria-checked="true"[^>]*>Se acabó</);
    expect(markup).toMatch(/aria-checked="true"[^>]*>1</);
  });
});
