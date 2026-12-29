import type { Centavos, Payment } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { receiptTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_PAID_ORDER } from './samples';

/**
 * TM-2043 (proposed, "propina-despues"): a tip the guest added after the charge is its own
 * payment of its tip alone (`amount` 0). The receipt prints it as a tip on its method, never as a
 * payment of $0.00.
 */
const card = SAMPLE_PAID_ORDER.payments?.find((p) => p.method === 'card');
if (card === undefined) throw new Error('the sample has a card payment');
const tipAfter: Payment = {
  ...card,
  id: '01900000-0000-7000-8000-00000000a043',
  amount: 0 as Centavos,
  tip: 2150 as Centavos,
  reference: null,
  tendered: null,
  change: null,
};
const text = (extra: Payment) =>
  ticketToText(
    composeTicket(
      receiptTicket({
        order: { ...SAMPLE_PAID_ORDER, payments: [...(SAMPLE_PAID_ORDER.payments ?? []), extra] },
        printedAt: '2026-12-27T20:00:00-06:00',
        context: SAMPLE_CONTEXT,
      }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

describe('a tip added after the charge on the receipt (TM-2043)', () => {
  it('prints as a tip on its method, with no $0.00 payment line', () => {
    const out = text(tipAfter);
    expect(out).toMatch(/Propina · Tarjeta( \(Cuenta \d+\))? +\$21\.50\n/);
    expect(out).not.toMatch(/\$0\.00\n +Propina/);
  });

  it('a cash one says what was handed over', () => {
    const out = text({
      ...tipAfter,
      method: 'cash',
      tendered: 2150 as Centavos,
      change: 0 as Centavos,
    });
    expect(out).toMatch(/Propina · Efectivo( \(Cuenta \d+\))? +\$21\.50\n +Recibido +\$21\.50/);
  });
});
