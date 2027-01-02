import type { Order, OrderEvent } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { PosContext, type PosContextValue } from '../PosContext';
import { ClosedAccount } from './ClosedAccount';

// TM-2342 (waiter loop r175, proposed, recommended default): a bill a guest left without paying
// says so on the closed account, and offers no "Pide factura" (nothing was paid to invoice).
const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

const walk = (over: Partial<OrderEvent> = {}): OrderEvent =>
  ({
    id: id(501),
    kind: 'walked_out',
    at: new Date(T + 5_000).toISOString(),
    by: id(300),
    authorized_by: id(301),
    device_id: id(900),
    data: { cycle: 0, amount: 2500 },
    ...over,
  }) as unknown as OrderEvent;

function bill(walked: boolean, events: OrderEvent[] = [walk()]): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(403), label: '3' } },
    ana(),
  );
  const one = computeOrder({ ...addLine(empty, { item: PASTOR }, ana(1)), status: 'closed' });
  return {
    ...one,
    closed_at: new Date(T + 5_000).toISOString(),
    events: walked ? events : (one.events ?? []),
    totals: { ...one.totals, due: walked ? 2500 : 0 },
  } as Order;
}

const html = (order: Order, names: Record<string, string> = { [id(301)]: 'Marisol Pérez' }) =>
  renderToStaticMarkup(
    <PosContext.Provider
      value={
        { staffId: id(300), permissions: ['pos.sell', 'pos.pay'] } as unknown as PosContextValue
      }
    >
      <ClosedAccount
        order={order}
        names={names}
        onSame={() => undefined}
        onReopen={() => undefined}
      />
    </PosContext.Provider>,
  );

describe('a closed account the guest left without paying (TM-2342)', () => {
  it('says "Se fue sin pagar · $25.00 sin cobrar · autorizó Marisol" as a warning, not a paid bill', () => {
    const page = html(bill(true));
    expect(page).toMatch(/data-testid="closed-walkout"[^>]*>/);
    expect(page).toContain('Se fue sin pagar · $25.00 sin cobrar · autorizó Marisol');
    expect(page).not.toContain('Ya está pagada');
    expect(page).not.toContain('data-testid="closed-due"');
  });

  it('leaves out the manager when the tablet does not know the name', () => {
    expect(html(bill(true), {})).toContain('Se fue sin pagar · $25.00 sin cobrar<');
  });

  it('has no "Pide factura", and keeps "Pedir lo mismo" and "Reabrir cuenta"', () => {
    const page = html(bill(true));
    expect(page).not.toContain('data-testid="factura-ask"');
    expect(page).toContain('data-testid="order-same-button"');
    expect(page).toContain('Reabrir cuenta');
  });

  it('a walkout with no manager counts for nothing: a bill that owes, Pide factura stays', () => {
    const page = html(bill(true, [walk({ authorized_by: null })]));
    expect(page).not.toContain('data-testid="closed-walkout"');
    expect(page).toContain('data-testid="factura-ask"');
  });

  it('a bill paid in full shows no walkout line and still offers "Pide factura"', () => {
    const page = html(bill(false));
    expect(page).not.toContain('Se fue sin pagar');
    expect(page).toContain('data-testid="factura-ask"');
  });
});
