import type { OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KitchenClosedSheet } from './KitchenClosedSend';
import type { TicketRow } from './lines';

// #1837: in the pay flow the "La cocina cerró" sheet never offers "Enviar solo barra": a guest
// must not pay for a dish the kitchen will not make.
const row = (key: string, name: string): TicketRow => ({
  key,
  weight: false,
  line: { id: key, name, qty: '1' } as unknown as OrderLine,
});

const sheet = (payFlow: boolean) =>
  renderToStaticMarkup(
    <KitchenClosedSheet
      asking={{
        orderId: 'o1',
        out: undefined,
        which: 'ready',
        keep: undefined,
        pin: [row('a', 'Taco')],
        free: [row('b', 'Agua')],
        payFlow,
      }}
      authority={undefined}
      onAllow={() => Promise.resolve()}
      onBarOnly={() => undefined}
      onClose={() => undefined}
    />,
  );

describe('the "La cocina cerró" sheet (#1837)', () => {
  it('on the order screen offers the PIN, "Enviar solo barra" and Cancelar', () => {
    const html = sheet(false);
    expect(html).toContain('Pedir PIN de gerente');
    expect(html).toContain('Enviar solo barra');
    expect(html).toContain('Cancelar');
  });

  it('in the pay flow offers only the PIN and Cancelar', () => {
    const html = sheet(true);
    expect(html).toContain('Pedir PIN de gerente');
    expect(html).not.toContain('Enviar solo barra');
    expect(html).toContain('Cancelar');
  });
});
