import type { Order, OrderEvent, Payment } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { computeOrder } from '@tamal/money';
import { receiptTicket } from '@tamal/tickets';
import { SAMPLE_CONTEXT } from '@tamal/tickets/samples';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { billNow } from '../../../local/dishRefund';
import { id, item, LOCATION_ID } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { ClosedAccount } from './ClosedAccount';

/**
 * #1787 (waiter loop r41): a closed account shows, per payment, the method, what it put on the
 * bill, the tip and, for cash, what was handed over and the change, so the figures add up on
 * screen; after a dish refund, "Devuelto" and "Total actual". The paper receipt prints the same
 * figures. Every figure is a stored fact of the order (or `@tamal/money`'s sum of them).
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-27T19:40:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const GRINGA = item(210, 'Gringa de pastor', 8500);
const CERVEZA = item(211, 'Cerveza Corona', 4500);

/** A payment's own fields, in plain numbers (the fixture casts them to the contract's types). */
type PaymentFields = Record<string, string | number>;

function closedOf(dishes: (typeof GRINGA)[], payments: PaymentFields[], refunds = 0): Order {
  let order = openOrder(
    { location: LOCATION, folio: 'C-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  dishes.forEach((dish, at) => {
    order = addLine(order, { item: dish }, ana(at + 1));
  });
  const checkId = order.checks[0]?.id ?? '';
  const pays = payments.map(
    (p, at) =>
      ({
        id: id(8000 + at),
        check_id: checkId,
        shift_id: id(700),
        tip: 0,
        created_at: '2026-12-27T19:43:00Z',
        created_by: id(300),
        device_id: id(900),
        ...p,
      }) as unknown as Payment,
  );
  const lines = order.lines ?? [];
  const beer = lines.find((l) => l.name === CERVEZA.name);
  const events: OrderEvent[] =
    refunds > 0 && beer !== undefined
      ? [
          {
            id: id(9500),
            kind: 'dish_refunded',
            at: '2026-12-27T19:50:00Z',
            by: id(301),
            device_id: id(900),
            data: {
              payment_id: pays[0]?.id ?? '',
              shift_id: id(700),
              items: [{ line_id: beer.id, qty: String(refunds) }],
              amount: 4500 * refunds,
              tip: 0,
              cycle: 0,
            },
          } as unknown as OrderEvent,
        ]
      : [];
  return computeOrder({
    ...order,
    status: 'closed',
    closed_at: '2026-12-27T19:44:00Z',
    payments: pays,
    events: [...(order.events ?? []), ...events],
  });
}

const screen = (order: Order) =>
  renderToStaticMarkup(<ClosedAccount order={order} names={{}} onReopen={() => undefined} />)
    .replace(/<[^>]+>/g, '\n')
    .replace(/&amp;/g, '&');

const paper = (order: Order) =>
  ticketToText(
    composeTicket(
      receiptTicket({
        order,
        printedAt: '2026-12-27T20:00:00Z',
        context: SAMPLE_CONTEXT,
        refunds: billNow(order),
      }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

/** Every "$1,234.56" on a text, in centavos. */
const amounts = (text: string): number[] =>
  [...text.matchAll(/\$([\d,]+)\.(\d{2})/g)].map(
    (m) => Number((m[1] ?? '').replaceAll(',', '')) * 100 + Number(m[2]),
  );

const CASH_TIP = { method: 'cash', amount: 8500, tip: 850, tendered: 20000, change: 10650 };
const CARD_TIP = { method: 'card', amount: 13000, tip: 1950 };

describe('a closed account shows the tip of each payment (#1787)', () => {
  it('cash with a tip: received = applied + tip + change, on one line', () => {
    const text = screen(closedOf([GRINGA], [CASH_TIP]));
    const line = 'Efectivo $85.00 + propina $8.50 · recibido $200.00 · cambio $106.50';
    expect(text).toContain(line);
    const [applied, tip, received, change] = amounts(line);
    expect((applied ?? 0) + (tip ?? 0) + (change ?? 0)).toBe(received);
  });

  it('card with a tip: the charged total, as the guest’s card slip says', () => {
    const text = screen(closedOf([GRINGA, CERVEZA], [CARD_TIP]));
    expect(text).toContain('Tarjeta $130.00 + propina $19.50 = $149.50 cobrados');
  });

  it('a payment with no tip and no change reads as before', () => {
    const text = screen(closedOf([GRINGA], [{ method: 'card', amount: 8500 }]));
    expect(text).toContain('Tarjeta $85.00');
    expect(text).not.toContain('propina');
    expect(text).not.toContain('cobrados');
  });

  it('cash with change and no tip: what was handed over and the change', () => {
    const text = screen(
      closedOf([GRINGA], [{ method: 'cash', amount: 8500, tendered: 10000, change: 1500 }]),
    );
    expect(text).toContain('Efectivo $85.00 · recibido $100.00 · cambio $15.00');
    expect(text).not.toMatch(/Cambio \$15\.00/);
  });

  it('cash handed over exactly with a tip: what was received, as the receipt says it', () => {
    const order = closedOf(
      [GRINGA],
      [{ method: 'cash', amount: 8500, tip: 850, tendered: 9350, change: 0 }],
    );
    expect(screen(order)).toContain('Efectivo $85.00 + propina $8.50 · recibido $93.50');
    expect(screen(order)).not.toContain('cobrados');
    expect(paper(order)).toMatch(/Recibido +\$93\.50/);
  });

  it('a QR payment with a tip keeps its words and says what it charged, as the receipt does', () => {
    const order = closedOf([GRINGA], [{ method: 'qr', amount: 8500, tip: 850 }]);
    expect(screen(order)).toContain('$85.00 + propina $8.50 = $93.50 cobrados');
    expect(paper(order)).toMatch(/Cobrado +\$93\.50/);
  });

  it('split payments: each row adds up on its own', () => {
    const text = screen(
      closedOf(
        [GRINGA, CERVEZA],
        [
          { method: 'card', amount: 7500, tip: 750 },
          { method: 'cash', amount: 5500, tip: 500, tendered: 10000, change: 4000 },
        ],
      ),
    );
    expect(text).toContain('Tarjeta $75.00 + propina $7.50 = $82.50 cobrados');
    expect(text).toContain('Efectivo $55.00 + propina $5.00 · recibido $100.00 · cambio $40.00');
  });
});

describe('a closed account after a dish refund (#1787)', () => {
  it('says what was given back and what the bill is worth now', () => {
    const text = screen(closedOf([GRINGA, CERVEZA], [CARD_TIP], 1));
    expect(text).toMatch(/Devuelto\n+−\$45\.00/);
    expect(text).toMatch(/Total actual\n+\$85\.00/);
    // the payment still says what the card was charged
    expect(text).toContain('Tarjeta $130.00 + propina $19.50 = $149.50 cobrados');
  });

  it('an over-refund (flagged by the server) is shown as it is and marked for a manager', () => {
    // two beers back from a bill with one: more than the dish, so the refund is over
    const text = screen(closedOf([GRINGA, CERVEZA], [CARD_TIP], 2));
    expect(text).toMatch(/Devuelto · revisar\n+−\$90\.00/);
    expect(text).toMatch(/Total actual\n+\$40\.00/);
  });

  it('shows no refund lines when nothing was given back', () => {
    const text = screen(closedOf([GRINGA, CERVEZA], [CARD_TIP]));
    expect(text).not.toContain('Devuelto');
    expect(text).not.toContain('Total actual');
  });
});

describe('the paper receipt prints the figures the closed account shows (#1787)', () => {
  it('cash with a tip: applied, tip, received and change', () => {
    const order = closedOf([GRINGA], [CASH_TIP]);
    const out = paper(order);
    expect(out).toMatch(
      /Efectivo +\$85\.00\n +Propina +\$8\.50\n +Recibido +\$200\.00\n +Cambio +\$106\.50/,
    );
    for (const figure of amounts('$85.00 $8.50 $200.00 $106.50')) {
      expect(amounts(screen(order))).toContain(figure);
      expect(amounts(out)).toContain(figure);
    }
  });

  it('card with a tip: what was charged', () => {
    const out = paper(closedOf([GRINGA, CERVEZA], [CARD_TIP]));
    expect(out).toMatch(/Tarjeta +\$130\.00\n +Propina +\$19\.50\n +Cobrado +\$149\.50/);
  });

  it('after a refund: Devuelto and TOTAL ACTUAL, the same as on screen', () => {
    const order = closedOf([GRINGA, CERVEZA], [CARD_TIP], 1);
    const out = paper(order);
    expect(out).toMatch(/Devuelto +-\$45\.00\nTOTAL ACTUAL +\$85\.00/);
    const shown = amounts(screen(order));
    for (const figure of [13000, 4500, 8500, 1950, 14950]) {
      expect(shown).toContain(figure);
      expect(amounts(out)).toContain(figure);
    }
  });
});
