import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { formatCentavos, S } from '../../../strings';
import { lostUnderSheetBody, moneyKeptOn } from './lostUnderSheet';

const CHECK = '00000000-0000-4000-8000-0000000000c1';
const T0 = Date.parse('2026-12-19T20:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

/** An open order of one check whose guest started paying by QR at T0, held until `hold`. */
function withQrCheckout(hold: number): Order {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    status: 'open',
    table_label: '6',
    payments: [],
    events: [
      {
        id: '00000000-0000-4000-8000-00000000e100',
        kind: 'qr_checkout_started',
        at: at(0),
        data: {
          checkout_id: '00000000-0000-4000-8000-00000000f100',
          check_id: CHECK,
          amount: 15000,
          tip: 0,
          hold_until: at(hold),
        },
      },
    ],
    totals: { paid: 0, due: 15000 },
    checks: [
      {
        id: CHECK,
        seq: 1,
        status: 'open',
        totals: { paid: 0, total: 15000, due: 15000, tip: 0 },
      },
    ],
  } as unknown as Order;
}

const pay = (amount: number, tip: number | null, reversed: boolean) => ({
  id: `00000000-0000-4000-8000-0000000000${amount}`,
  amount,
  tip,
  reversal: reversed ? { at: at(1) } : null,
});

describe('a cancelled order that still holds money under the pay sheet (#1142)', () => {
  it('counts the live payments with their tips and skips the reversed ones', () => {
    const order = {
      status: 'cancelled',
      payments: [pay(3000, 500, false), pay(2000, null, true), pay(1000, null, false)],
    } as unknown as Order;
    expect(moneyKeptOn(order)).toBe(4500);
  });

  it('is nothing for an order with no payment or only reversed ones', () => {
    expect(moneyKeptOn({ status: 'cancelled', payments: [] } as unknown as Order)).toBe(0);
    expect(
      moneyKeptOn({ status: 'cancelled', payments: [pay(2000, null, true)] } as unknown as Order),
    ).toBe(0);
    expect(moneyKeptOn(null)).toBe(0);
  });

  it('says the money was taken and what to do, never that nothing was charged', () => {
    const order = { status: 'cancelled', payments: [pay(3000, null, false)] } as unknown as Order;
    const body = lostUnderSheetBody(null, T0, order);
    expect(body).toBe(S.pos.orderScreen.cancelledPaidBody(formatCentavos(3000)));
    expect(body).not.toContain('no se cobró nada');
  });
});

describe('what the screen says when the order under the pay sheet is gone (#1128)', () => {
  it('says nothing was charged when the screen saw no QR payment', () => {
    expect(lostUnderSheetBody(null, T0)).toBe(S.pos.orderScreen.lostWhilePayingBody);
  });

  it('does not say nothing was charged while a guest’s QR payment may still be captured', () => {
    expect(lostUnderSheetBody(withQrCheckout(10), Date.parse(at(2)))).toBe(
      S.pos.orderScreen.lostWhilePayingQr,
    );
  });

  it('says nothing was charged once that QR hold has run out', () => {
    expect(lostUnderSheetBody(withQrCheckout(10), Date.parse(at(11)))).toBe(
      S.pos.orderScreen.lostWhilePayingBody,
    );
  });
});
