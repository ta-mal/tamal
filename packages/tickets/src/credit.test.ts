import type { Centavos, Check, Order } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { billTicket, receiptTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_OPEN_ORDER, SAMPLE_SPLIT_ORDER } from './samples';

const text = (ticket: Ticket, columns = 48) =>
  ticketToText(composeTicket(ticket, { columns, codePage: 'cp850' })).join('\n');

const printedAt = '2026-12-01T14:10:00-06:00';

/** A check of the split sample with its own amounts (nothing is recomputed). */
function made(seq: number, inSplit: boolean, total: number, paid: number): Check {
  const base = SAMPLE_SPLIT_ORDER.checks[0];
  if (base === undefined) throw new Error('no sample check');
  return {
    ...base,
    id: `check-${seq}`,
    seq,
    in_split: inSplit,
    status: 'open',
    equal_part: null,
    totals: {
      ...base.totals,
      total: total as Centavos,
      paid: paid as Centavos,
      due: (total - paid) as Centavos,
    },
  };
}

/** Check 1 owes $90.00, check 2 $60.00; a check a later split dropped holds $40.00 paid. */
function withCredit(heldByDropped = 4000): Order {
  return {
    ...SAMPLE_OPEN_ORDER,
    split_mode: 'by_item',
    checks: [made(1, true, 9000, 0), made(2, true, 6000, 0), made(3, false, 0, heldByDropped)],
  };
}

describe('a bill or receipt of a check that a dropped check holds credit for (#1058)', () => {
  it('prints what is still owed on the bill of one check', () => {
    const out = text(
      billTicket({ order: withCredit(), checkId: 'check-1', printedAt, context: SAMPLE_CONTEXT }),
    );
    expect(out).toMatch(/TOTAL +\$90\.00/);
    expect(out).toMatch(/Abonado en otra cuenta +-\$40\.00/);
    expect(out).toMatch(/Por pagar +\$50\.00/);
  });

  it('#1061: the bill of a check with its own partial payment prints Pagado, so the numbers add up', () => {
    // Check 1 owes $90.00 and holds $20.00 paid; a dropped check holds $40.00: $30.00 is left.
    const order: Order = {
      ...withCredit(),
      checks: [made(1, true, 9000, 2000), made(2, true, 6000, 0), made(3, false, 0, 4000)],
    };
    const out = text(billTicket({ order, checkId: 'check-1', printedAt, context: SAMPLE_CONTEXT }));
    expect(out).toMatch(
      /TOTAL +\$90\.00\n(.*\n)*\s*Pagado +\$20\.00\n\s*Abonado en otra cuenta +-\$40\.00\n\s*Por pagar +\$30\.00/,
    );
    // Without a payment of its own the bill has no Pagado line.
    const none = text(
      billTicket({ order: withCredit(), checkId: 'check-1', printedAt, context: SAMPLE_CONTEXT }),
    );
    expect(none).not.toContain('Pagado');
  });

  it('prints nothing extra for a check the credit does not touch', () => {
    const out = text(
      billTicket({ order: withCredit(), checkId: 'check-2', printedAt, context: SAMPLE_CONTEXT }),
    );
    expect(out).not.toContain('Abonado');
    expect(out).not.toContain('Por pagar');
  });

  it('prints what is left of each check in the list of the whole order', () => {
    const out = text(billTicket({ order: withCredit(), printedAt, context: SAMPLE_CONTEXT }));
    expect(out).toMatch(/Cuenta 1 +\$90\.00\n\s+Por pagar +\$50\.00\n\s*Cuenta 2 +\$60\.00/);
  });

  it('prints the net due on a receipt, and no due when the credit covers the check', () => {
    const part = text(
      receiptTicket({
        order: withCredit(),
        checkId: 'check-1',
        printedAt,
        context: SAMPLE_CONTEXT,
      }),
    );
    expect(part).toMatch(/Por pagar +\$50\.00/);
    expect(part).not.toMatch(/Por pagar +\$90\.00/);
    const covered = text(
      receiptTicket({
        order: withCredit(20000),
        checkId: 'check-1',
        printedAt,
        context: SAMPLE_CONTEXT,
      }),
    );
    expect(covered).toMatch(/Abonado en otra cuenta +-\$90\.00/);
    expect(covered).not.toContain('Por pagar');
  });

  it('fits a 32-column printer', () => {
    const out = text(
      billTicket({ order: withCredit(), checkId: 'check-1', printedAt, context: SAMPLE_CONTEXT }),
      32,
    );
    expect(out).toMatch(/Abonado en otra cuenta\s*-\$40\.00/);
  });
});
