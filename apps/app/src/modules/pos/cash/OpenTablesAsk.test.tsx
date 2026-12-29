import type { OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, shiftOf } from '../../../local/fixtures.testing';
import { lineOf, openOrderOf, T0_MS } from '../floor/orders.testing';
import { OpenTablesAsk, openTablesOf } from './OpenTablesAsk';

/**
 * Waiter loop r91 (proposed, recommended default "cerrar-por-que", TM-1974): the warning before
 * the count names why tables are open (dishes nobody sent, bills paid in part), not only how many.
 */
const sent = { sent_at: new Date(T0_MS).toISOString() };
const table = (n: number) => ({ id: id(420 + n), label: String(n) });
const shift = shiftOf(1);

const ask = (tables: string[], unsent: number, partial: number) =>
  renderToStaticMarkup(
    <OpenTablesAsk
      tables={tables}
      unsent={unsent}
      partial={partial}
      onGo={() => undefined}
      onBack={() => undefined}
    />,
  );

describe('what the close warning counts (TM-1974)', () => {
  it('counts the dishes nobody sent and the bills paid in part', () => {
    const orders = [
      openOrderOf(1, { table: table(1), lines: [lineOf(1, 'Pozole', 5000, sent)] }),
      openOrderOf(2, {
        table: table(2),
        lines: [
          lineOf(2, 'Taco', 3000),
          lineOf(3, 'Taco', 3000, { qty: '2' as unknown as OrderLine['qty'] }),
        ],
      }),
      openOrderOf(3, { table: table(3), paid: 2000, lines: [lineOf(4, 'Sopa', 6000, sent)] }),
    ];
    const open = openTablesOf(shift, orders);
    expect(open.unsent).toBe(3);
    expect(open.partial).toBe(1);
  });

  it('says them in the same warning as the tables', () => {
    expect(ask(['Mesa 1'], 2, 1)).toContain(
      'Hay 1 mesa abierta · 2 platillos sin enviar · 1 cuenta con pago parcial. ¿Cerrar el turno de todos modos?',
    );
    expect(ask(['Mesa 1', 'Mesa 2'], 1, 2)).toContain(
      'Hay 2 mesas abiertas · 1 platillo sin enviar · 2 cuentas con pago parcial.',
    );
  });

  it('keeps the old warning when nothing is unsent or part paid', () => {
    expect(ask(['Mesa 1'], 0, 0)).toContain('Hay 1 mesa abierta. ¿Cerrar el turno de todos modos?');
  });
});
