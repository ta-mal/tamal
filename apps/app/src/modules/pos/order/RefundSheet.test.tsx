import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Authority } from '../../../pin/authority';
import { AGUA, id, LOCATION_ID, PASTOR, VOID_MANAGER } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { RefundSheet } from './RefundSheet';

// the payout lookup reads the tablet's database, which a static render has none of
vi.mock('./useTipPaidOut', () => ({ useTipPaidOut: () => null }));

/**
 * #1679 (proposed, "devolver-platillo"): what the refund sheet asks on a closed split bill (two
 * aguas and two tacos, card $75.00 + $7.50 tip, cash $35.00): the dishes with what is left, the
 * four reasons, the payment chips only with two or more payments, "Devolver también la propina"
 * off, and never a drawer figure.
 */
const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function closed(payments: 'split' | 'cardOnly'): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'D-0001', table: { id: id(403), label: '3' } },
    ana(),
  );
  let order = addLine(empty, { item: AGUA, qty: 2 }, ana(1));
  order = addLine(order, { item: PASTOR, qty: 2 }, ana(2));
  const checkId = order.checks[0]?.id ?? '';
  const card = {
    checkId,
    method: 'card' as const,
    amount: payments === 'split' ? 7500 : 11000,
    tip: 750,
    reference: '4242',
  };
  order = addPayment(order, card, ana(3), id(700));
  if (payments === 'split') {
    order = addPayment(
      order,
      { checkId, method: 'cash', amount: 3500, tip: 0, tendered: 3500 },
      ana(4),
      id(700),
    );
  }
  return computeOrder({ ...order, status: 'closed' });
}

const authority = (managers = [VOID_MANAGER]) =>
  ({
    managers,
    reopeners: [],
    priceApprovers: [],
    cashApprovers: [],
    soldOutApprovers: [],
    waitOf: () => Promise.resolve(0),
    ask: () => Promise.reject(new Error('not used')),
    waitOfAny: () => Promise.resolve(0),
    nextWaitOf: () => Promise.resolve(0),
    nextWaitOfAny: () => Promise.resolve(0),
    askAny: () => Promise.reject(new Error('not used')),
  }) as Authority;

const html = (order: Order, managers?: Parameters<typeof authority>[0]) =>
  renderToStaticMarkup(
    <RefundSheet
      order={order}
      authority={authority(managers)}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the refund sheet of a closed bill (#1679)', () => {
  it('lists the dishes with what is left, and the four reasons', () => {
    const markup = html(closed('split'));
    expect(markup).toContain('Devolver un platillo de D-0001');
    expect(markup).toContain('Agua de horchata ×2');
    expect(markup).toContain('Taco al pastor ×2');
    for (const reason of [
      'No llegó a la mesa',
      'Problema de calidad',
      'Se cobró de más',
      'Otro motivo',
    ]) {
      expect(markup).toContain(reason);
    }
  });

  it('asks which payment only with two or more, the last card one preselected', () => {
    const split = html(closed('split'));
    expect(split).toContain('Devolver en el cobro');
    expect(split).toContain('Tarjeta $75.00');
    expect(split).toContain('Efectivo $35.00');
    expect(html(closed('cardOnly'))).not.toContain('Devolver en el cobro');
  });

  it('offers the tip off by default, with its amount, and says nothing of the drawer', () => {
    const markup = html(closed('split'));
    expect(markup).toMatch(/aria-pressed="false"[^>]*data-testid="refund-tip"/);
    expect(markup).toContain('Devolver también la propina ($7.50)');
    expect(markup).not.toMatch(/cajón|Debía haber|Efectivo en caja/);
  });

  it('names no manager chip with one manager, and says so with none', () => {
    expect(html(closed('split'))).not.toContain('refund-who');
    const two = html(closed('split'), [
      VOID_MANAGER,
      { ...VOID_MANAGER, id: id(302), display_name: 'Beto' },
    ]);
    expect(two).toContain('refund-who');
    expect(two).toContain('Beto');
    expect(html(closed('split'), [])).toContain('Nadie con permiso para anular tiene PIN');
  });
});
