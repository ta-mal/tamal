import type { Centavos } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { receiptTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_PAID_ORDER } from './samples';

/**
 * #1787: the receipt says what a tipped card payment charged ("Cobrado"), as the closed account
 * on screen does, and a receipt reprinted after a dish refund says what was given back and what
 * the bill is worth now. Both figures come from the caller (`@tamal/money`): nothing is added or
 * subtracted here.
 */
const printedAt = '2026-12-27T20:00:00-06:00';
const text = (refunds?: { refunded: Centavos; now: Centavos } | null) =>
  ticketToText(
    composeTicket(
      receiptTicket({
        order: SAMPLE_PAID_ORDER,
        printedAt,
        context: SAMPLE_CONTEXT,
        ...(refunds === undefined ? {} : { refunds }),
      }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

describe('the receipt says what each payment charged and what a refund left (#1787)', () => {
  it('a card payment with a tip prints what was charged', () => {
    expect(text()).toMatch(/Tarjeta 4821 +\$400\.00\n +Propina +\$60\.00\n +Cobrado +\$460\.00/);
  });

  it('a cash payment says what was handed over, not a charged line', () => {
    const out = text();
    expect(out).toMatch(/Efectivo +\$339\.00\n +Propina +\$40\.00\n +Recibido +\$400\.00/);
    expect(out.match(/Cobrado/g) ?? []).toHaveLength(1);
  });

  it('after a refund: Devuelto and TOTAL ACTUAL, after the payments', () => {
    const out = text({ refunded: 4500 as Centavos, now: 69400 as Centavos });
    expect(out).toMatch(/Propinas +\$100\.00\nDevuelto +-\$45\.00\nTOTAL ACTUAL +\$694\.00/);
  });

  it('no refund: no refund lines', () => {
    expect(text(null)).not.toMatch(/Devuelto|TOTAL ACTUAL/);
  });
});
