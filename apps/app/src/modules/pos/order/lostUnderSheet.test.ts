import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { lostUnderSheetBody } from './lostUnderSheet';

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
