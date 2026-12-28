import type { Order, OrderEvent, Payment, PosStaff } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, item, LOCATION_ID } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { wholeBillRefund } from '../../../local/wholeBill';
import type { Authority } from '../../../pin/authority';
import { S } from '../../../strings';
import { PosContext, type PosContextValue } from '../PosContext';
import { ClosedAccount } from './ClosedAccount';
import { WholeRefundSheet } from './WholeRefundSheet';
import { wholeRefundLines } from './wholeRefundText';

/**
 * #1851 (proposed, recommended default "devolver-toda", waiter loop r57): the closed bill offers
 * "Devolver toda la cuenta"; its sheet says one amount per payment, tip included ("Tarjeta:
 * devolver $201.25 en la terminal"); once the bill is worth $0.00, "Reabrir cuenta" and the
 * refund buttons go and the bill says "Cuenta devuelta por completo".
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-27T19:40:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const GRINGA = item(210, 'Gringa de pastor', 8500);
const CORONA = item(211, 'Cerveza Corona', 4500);
const LAURA = { id: id(301), display_name: 'Laura', pin: { digits: 4 } } as unknown as PosStaff;

type PaymentFields = Record<string, string | number>;

/** 2 Coronas and a Gringa ($175.00), closed, paid as `payments` say; `whole` refunds all of it. */
function closedOf(payments: PaymentFields[], whole = false): Order {
  let order = openOrder(
    { location: LOCATION, folio: 'D-0057', table: { id: id(401), label: '1' } },
    ana(),
  );
  order = addLine(order, { item: CORONA }, ana(1));
  order = addLine(order, { item: CORONA }, ana(2));
  order = addLine(order, { item: GRINGA }, ana(3));
  const checkId = order.checks[0]?.id ?? '';
  const pays = payments.map(
    (p, at) =>
      ({
        id: id(8000 + at),
        check_id: checkId,
        shift_id: id(700),
        tip: 0,
        created_at: `2026-12-27T19:4${String(at)}:00Z`,
        created_by: id(300),
        device_id: id(900),
        ...p,
      }) as unknown as Payment,
  );
  const closed = computeOrder({
    ...order,
    status: 'closed',
    closed_at: '2026-12-27T19:44:00Z',
    payments: pays,
  });
  const plan = whole ? wholeBillRefund(closed) : null;
  const events: OrderEvent[] = (plan?.parts ?? []).map(
    (part, n) =>
      ({
        id: id(9500 + n),
        kind: 'dish_refunded',
        at: '2026-12-27T20:00:00Z',
        by: id(300),
        authorized_by: LAURA.id,
        device_id: id(900),
        reason_code: 'calidad',
        data: {
          payment_id: part.paymentId,
          shift_id: id(700),
          items: plan?.items.map((i) => ({ line_id: i.lineId, qty: i.qty })) ?? [],
          amount: part.amount,
          tip: part.tip,
          cycle: 0,
          whole_bill_id: id(9600),
        },
      }) as unknown as OrderEvent,
  );
  return { ...closed, events: [...(closed.events ?? []), ...events] };
}

const CARD = { method: 'card', amount: 17500, tip: 2625 };
const SPLIT = [
  { method: 'cash', amount: 10000 },
  { method: 'card', amount: 7500, tip: 1125 },
];

const text = (markup: string) => markup.replace(/<[^>]+>/g, '\n').replace(/&amp;/g, '&');

const account = (order: Order) =>
  renderToStaticMarkup(
    <PosContext.Provider
      value={{ permissions: ['pos.sell', 'pos.pay'] } as unknown as PosContextValue}
    >
      <ClosedAccount
        order={order}
        names={{}}
        onRefund={() => undefined}
        onRefundWhole={() => undefined}
        onReopen={() => undefined}
      />
    </PosContext.Provider>,
  );

/** What the sheet says goes back, one line per payment (`wholeRefundLines`, as the sheet shows). */
const amounts = (order: Order, when: 'before' | 'after' = 'before') =>
  wholeRefundLines(order, wholeBillRefund(order)?.parts ?? [], when)
    .map((l) => l.text)
    .join('\n');

/** The sheet itself, for a bill with no tip (a tip asks the tablet's payouts, not read here). */
const sheet = (order: Order) =>
  text(
    renderToStaticMarkup(
      <WholeRefundSheet
        order={order}
        authority={{ managers: [LAURA] } as unknown as Authority}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    ),
  );

describe('Devolver toda la cuenta (#1851)', () => {
  it('a closed bill with something left offers it beside Devolver un platillo, and Reabrir cuenta stays', () => {
    const markup = account(closedOf([CARD]));
    expect(markup).toContain('data-testid="refund-whole-button"');
    expect(text(markup)).toContain(S.pos.wholeRefund.button);
    expect(text(markup)).toContain(S.pos.refund.button);
    expect(text(markup)).toContain(S.pos.reopen.button);
  });

  it('r57: the sheet says one amount for the card, tip included, and after the PIN what to do', () => {
    const order = closedOf([CARD]);
    expect(S.pos.wholeRefund.button).toBe('Devolver toda la cuenta');
    expect(amounts(order)).toBe('Tarjeta: devolver $201.25 en la terminal');
    expect(amounts(order, 'after')).toBe(
      'Devuelve $201.25 en la terminal de tarjeta. Aquí solo se anota.',
    );
  });

  it('a bill paid in cash and by card: one amount per payment method', () => {
    expect(amounts(closedOf(SPLIT))).toBe(
      'Efectivo: entregar $100.00 del cajón\nTarjeta: devolver $86.25 en la terminal',
    );
  });

  it('the sheet: the amount, the four reasons and the PIN asked once a reason is picked', () => {
    const out = sheet(closedOf([{ method: 'card', amount: 17500 }]));
    expect(out).toContain('Tarjeta: devolver $175.00 en la terminal');
    for (const r of S.pos.refund.reasons) expect(out).toContain(r.label);
    expect(out).toContain(S.pos.wholeRefund.choose);
  });

  it('once the whole bill went back ("Total actual $0.00"): no Reabrir cuenta, nothing more to refund', () => {
    const order = closedOf([CARD], true);
    const out = text(account(order));
    expect(out).toContain('Total actual');
    expect(out).toContain('$0.00');
    expect(out).toContain(S.pos.wholeRefund.allBack);
    expect(out).not.toContain(S.pos.reopen.button);
    expect(out).not.toContain(S.pos.wholeRefund.button);
    expect(out).not.toContain(S.pos.refund.button);
    expect(out).toContain('toda la cuenta');
  });

  it('a split bill given back whole is $0.00 too', () => {
    const out = text(account(closedOf(SPLIT, true)));
    expect(out).toContain(S.pos.wholeRefund.allBack);
    expect(out).not.toContain(S.pos.reopen.button);
  });
});
