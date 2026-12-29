import type { Order } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, item, LOCATION_ID } from '../../../local/fixtures.testing';
import { type Actor, addLine, closeIfPaid, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { addTipAfter } from '../../../local/tipAfterDocs';
import { closedPaymentText, paymentLabel, PaymentsStrip } from './PaymentsStrip';

/**
 * #2043 (proposed): on a closed bill each standing card or cash payment has "Agregar propina";
 * the tip added after reads "Propina · Tarjeta $32.25", never "Tarjeta $0.00", on the closed bill,
 * the reopened one and the reversal sheet.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-29T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const DISH = item(212, 'Orden de 3 tacos', 21500);

function tipped(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'C-0001', table: { id: id(402), label: '2' } },
    ana(),
  );
  const order = addLine(empty, { item: DISH }, ana(1));
  const checkId = order.checks[0]?.id ?? '';
  const paid = addPayment(order, { checkId, method: 'card', amount: 21500, tip: 0 }, ana(2), id(7));
  const closed = closeIfPaid(paid, ana(3));
  return addTipAfter(closed, { checkId, method: 'card', tip: 3225 }, ana(60), id(7));
}

const strip = (order: Order, more: Partial<Parameters<typeof PaymentsStrip>[0]> = {}) =>
  renderToStaticMarkup(<PaymentsStrip order={order} names={{}} detail {...more} />);

describe('a tip added after the charge, on the payments (#2043)', () => {
  it('reads "Propina · Tarjeta $32.25", never $0.00', () => {
    const order = tipped();
    const tip = order.payments?.[1];
    if (tip === undefined) throw new Error('no tip payment');
    expect(paymentLabel(tip)).toBe('Propina · Tarjeta $32.25');
    expect(closedPaymentText(tip)).toBe('Propina · Tarjeta $32.25');
    const markup = strip(order);
    expect(markup).toContain('Tarjeta $215.00');
    expect(markup).toContain('Propina · Tarjeta $32.25');
    expect(markup).not.toContain('$0.00');
  });

  it('"Agregar propina" on the standing charge only, not on the tip nor a reversed one', () => {
    const order = tipped();
    const asked: string[] = [];
    const markup = strip(order, { onAddTip: (p) => asked.push(p.id) });
    expect(markup.match(/data-testid="add-tip-button"/g)).toHaveLength(1);
    expect(markup).toContain('>Agregar propina</button>');
    const reversed = {
      ...order,
      payments: (order.payments ?? []).map((p, i) =>
        i === 0
          ? {
              ...p,
              reversal: {
                at: p.created_at,
                by: id(300),
                authorized_by: id(301),
                authorization_proof: 'x',
                reason_code: 'other',
                note: null,
              },
            }
          : p,
      ),
    } as Order;
    expect(strip(reversed, { onAddTip: () => undefined })).not.toContain('add-tip-button');
    expect(strip(order)).not.toContain('add-tip-button'); // a person who may not take payments
  });

  it('with no shift open the button is shown disabled with the reason', () => {
    const markup = strip(tipped(), {
      onAddTip: () => undefined,
      addTipBlocked: 'Abre la caja para cobrar la propina.',
    });
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*data-testid="add-tip-button"/);
    expect(markup).toContain('Abre la caja para cobrar la propina.');
  });
});
