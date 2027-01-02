import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DrawerBlock } from '../../../local/changeMethodDrawer';
import { ChangeMethodBlocked } from './ChangeMethodBlocked';

/** TM-2340: the refusal comes first, with "Reabrir cuenta" and "Cerrar", no chips, no PIN pad. */
const html = (block: DrawerBlock) =>
  renderToStaticMarkup(
    <ChangeMethodBlocked
      block={block}
      title="Cambiar forma de pago de Efectivo $215.00 en F-0001"
      onReopen={() => undefined}
      onClose={() => undefined}
    />,
  );

describe('the sheet of a payment taken in another drawer (TM-2340)', () => {
  it('names the caja that took it and offers Reabrir cuenta and Cerrar', () => {
    const markup = html({ kind: 'open_elsewhere', cashier: 'Beto' });
    expect(markup).toContain('Se cobró en la caja de Beto. Cámbialo desde esa caja.');
    expect(markup).toContain('Reabrir cuenta');
    expect(markup).toContain('Cerrar');
  });

  it('says so plainly when the cashier is not known', () => {
    expect(html({ kind: 'open_elsewhere', cashier: null })).toContain(
      'Se cobró en otra caja. Cámbialo desde esa caja.',
    );
  });

  it('says the shift closed', () => {
    expect(html({ kind: 'closed' })).toContain('El turno de esa caja ya cerró');
  });

  it('shows no method chips and no PIN pad', () => {
    for (const block of [{ kind: 'closed' }, { kind: 'no_open_shift' }] as DrawerBlock[]) {
      const markup = html(block);
      expect(markup).not.toContain('pos-chip');
      expect(markup).not.toContain('radio');
      expect(markup).not.toContain('pin-key');
      expect(markup).toContain('Reabrir cuenta');
    }
  });
});
