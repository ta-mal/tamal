import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { PosContext, type PosContextValue } from '../PosContext';
import { ClosedAccount } from './ClosedAccount';
import { ClosedFactura } from './ClosedFactura';

// TM-2322 (waiter loop r167, proposed, recommended default): a guest who asks for a factura after
// the table closed gets "Pide factura" on the closed account, with no PIN and no reopen.
const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function closedOrder(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0012', table: { id: id(403), label: '2' } },
    ana(),
  );
  return computeOrder({ ...addLine(empty, { item: PASTOR }, ana(1)), status: 'closed' });
}

const at = (order: Order) => (
  <PosContext.Provider
    value={{ staffId: id(300), permissions: ['pos.sell'] } as unknown as PosContextValue}
  >
    <ClosedAccount order={order} names={{}} onReopen={() => undefined} />
  </PosContext.Provider>
);

describe('"Pide factura" on a closed account (TM-2322)', () => {
  it('is on the closed account, and it is a button that asks for no PIN', () => {
    const page = renderToStaticMarkup(at(closedOrder()));
    expect(page).toContain('data-testid="factura-ask"');
    expect(page).toContain('Pide factura');
    expect(page).not.toContain('PIN');
  });

  it('is not on a tablet with nobody signed in', () => {
    const page = renderToStaticMarkup(
      <ClosedAccount order={closedOrder()} names={{}} onReopen={() => undefined} />,
    );
    expect(page).not.toContain('data-testid="factura-ask"');
  });

  it('is one button for the one check of the bill', () => {
    const order = closedOrder();
    const page = renderToStaticMarkup(
      <PosContext.Provider value={{ staffId: id(300) } as unknown as PosContextValue}>
        <ClosedFactura order={order} />
      </PosContext.Provider>,
    );
    expect(page.match(/data-testid="factura-ask"/g)).toHaveLength(1);
    expect(page).toContain('Pide factura<');
  });

  it('is one button per check of a split bill, each named', () => {
    const order = closedOrder();
    const [one] = order.checks;
    if (one === undefined) throw new Error('The fixture has a check.');
    const split: Order = {
      ...order,
      checks: [
        { ...one, id: id(701), seq: 1 },
        { ...one, id: id(702), seq: 2 },
      ],
    };
    const page = renderToStaticMarkup(
      <PosContext.Provider value={{ staffId: id(300) } as unknown as PosContextValue}>
        <ClosedFactura order={split} />
      </PosContext.Provider>,
    );
    expect(page.match(/data-testid="factura-ask"/g)).toHaveLength(2);
    expect(page).toContain('Pide factura · Cuenta 1');
    expect(page).toContain('Pide factura · Cuenta 2');
  });
});
