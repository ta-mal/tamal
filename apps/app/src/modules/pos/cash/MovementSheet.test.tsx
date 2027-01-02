import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Centavos } from '@tamal/api-client';
import { S } from '../../../strings';
import { MovementSheet } from './CashScreen';

const T = S.pos.cash;

/** The sheet as it first opens on a drawer that should hold $500.00. */
function sheet(type: 'cash_in' | 'cash_out', seesCash: boolean): string {
  return renderToStaticMarkup(
    <MovementSheet
      type={type}
      reasons={[{ code: 'supplies', label: 'Compra de insumos' }]}
      authority={null}
      sales={[]}
      onFixChange={() => undefined}
      cashNow={50000 as Centavos}
      seesCash={seesCash}
      onSavedOver={() => undefined}
      onSave={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );
}

describe('the Salida sheet follows Retiro on the drawer it shows (TM-2278, #1666)', () => {
  it('a manager reads the cash now under "Salida de efectivo"', () => {
    const html = sheet('cash_out', true);
    expect(html).toContain(T.newOut);
    expect(html).toContain(`${T.cashNow}: $500.00`);
  });

  it('a cashier sees no figure of the drawer: the count stays blind', () => {
    const html = sheet('cash_out', false);
    expect(html).toContain(T.newOut);
    expect(html).not.toContain(T.cashNow);
    expect(html).not.toContain('$500.00');
  });

  it('an Entrada shows no figure, as before', () => {
    const html = sheet('cash_in', true);
    expect(html).toContain(T.newIn);
    expect(html).not.toContain(T.cashNow);
  });
});
