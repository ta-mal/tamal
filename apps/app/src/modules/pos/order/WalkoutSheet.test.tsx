import type { Centavos } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Authority } from '../../../pin/authority';
import { walkoutAsk, WalkoutSheet } from './WalkoutSheet';

/**
 * #1994 (proposed, "fuga-gerente", design 08 section 5.6): "Se fue sin pagar · Mesa 1" says what
 * is still owed and what was paid (a sale), and asks a manager's PIN every time; the picker only
 * when the PIN alone cannot say who.
 */
const MARISOL = { id: 'm1', display_name: 'Marisol', pin: { digits: 4 } };
const authorityOf = (managers: unknown[]) =>
  ({
    managers,
    reopeners: [],
    priceApprovers: [],
    cashApprovers: [],
    waitOf: () => Promise.resolve(0),
    ask: () => Promise.reject(new Error('not used')),
    waitOfAny: () => Promise.resolve(0),
    askAny: () => Promise.reject(new Error('not used')),
  }) as unknown as Authority;

const html = (paid: number, managers: unknown[] = [MARISOL], unsent = false) =>
  renderToStaticMarkup(
    <WalkoutSheet
      where="Mesa 1"
      due={8000 as Centavos}
      paid={paid as Centavos}
      unsent={unsent}
      authority={authorityOf(managers)}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the "Se fue sin pagar" sheet (#1994)', () => {
  it('shows what is owed, what was paid stays a sale, and that nothing is charged to the waiter', () => {
    const markup = html(5000);
    expect(markup).toContain('Se fue sin pagar · Mesa 1');
    expect(markup).toContain('Falta por cobrar $80.00');
    expect(markup).toContain('Ya se cobró $50.00: se queda como venta.');
    expect(markup).toContain('No se le cobra al mesero.');
    expect(markup).toContain('Nota (opcional)');
  });

  it('says nothing was paid by leaving the paid line out', () => {
    expect(html(0)).not.toContain('Ya se cobró');
  });

  it("asks a manager's PIN, with no picker for one approver, and the pad ready", () => {
    const markup = html(5000);
    expect(markup).toContain('pos-void-pad');
    expect(markup).toContain('data-ready="true"');
    expect(markup).not.toContain('role="radio"');
  });

  it('shows the picker when approvers have PINs of different lengths', () => {
    const beto = { id: 'm2', display_name: 'Beto', pin: { digits: 6 } };
    const markup = html(5000, [MARISOL, beto]);
    expect(markup).toContain('Gerente que autoriza');
    expect(markup).toContain('role="radio"');
  });

  // round 1 (skeptic): a dish nobody sent was never cooked; said before any PIN
  it('with a dish not sent, says to send or remove it first, and asks no PIN', () => {
    const markup = html(5000, [MARISOL], true);
    expect(markup).toContain('Primero envía o quita los platillos sin enviar.');
    expect(markup).not.toContain('pos-void-pad');
  });

  it('says so when nobody may allow it', () => {
    const markup = html(5000, []);
    expect(markup).toContain('Nadie con permiso para anular tiene PIN');
    expect(markup).not.toContain('pos-void-pad');
  });

  it('hands the store the trimmed note (none when blank) and the PIN', () => {
    const keys = { proofKey: new Uint8Array(32) };
    expect(walkoutAsk('  salieron  ', 'm1', keys)).toEqual({
      note: 'salieron',
      authorizer: { staffId: 'm1', keys },
    });
    expect(walkoutAsk('   ', 'm1', keys).note).toBeNull();
  });
});
