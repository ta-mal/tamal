import type { Centavos, Check, Order } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { billTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_OPEN_ORDER, SAMPLE_SPLIT_ORDER } from './samples';

/**
 * #1391: the paper test of the whole bill of a table split in three whose first part is paid:
 * what is paid and what is left are the figures Cobrar asks, and add up to the total.
 */
const printedAt = '2026-12-01T14:10:00-06:00';

function part(seq: number, total: number, paid: number): Check {
  const base = SAMPLE_SPLIT_ORDER.checks[0];
  if (base === undefined) throw new Error('no sample check');
  return {
    ...base,
    id: `check-${seq}`,
    seq,
    in_split: true,
    status: paid >= total ? 'paid' : 'open',
    equal_part: { part: seq, parts: 3 },
    totals: {
      ...base.totals,
      total: total as Centavos,
      paid: paid as Centavos,
      due: (total - paid) as Centavos,
    },
  };
}

// $140.00 in 3 equal parts: the extra centavo goes to the first parts (4667, 4667, 4666).
const PARTS = [4667, 4667, 4666];
const TOTAL = PARTS.reduce((sum, each) => sum + each, 0);

const order: Order = {
  ...SAMPLE_OPEN_ORDER,
  split_mode: 'equal',
  checks: [part(1, 4667, 4667), part(2, 4667, 0), part(3, 4666, 0)],
  totals: {
    ...SAMPLE_OPEN_ORDER.totals,
    total: TOTAL as Centavos,
    paid: 4667 as Centavos,
    due: (TOTAL - 4667) as Centavos,
  },
};

const out = ticketToText(
  composeTicket(billTicket({ order, printedAt, context: SAMPLE_CONTEXT }), {
    columns: 48,
    codePage: 'cp850',
  }),
).join('\n');

describe('the printed whole bill of a partly paid split table (#1391)', () => {
  it('parts add up to the total in centavos', () => {
    expect(TOTAL).toBe(14000);
  });

  it('prints the table total, what is paid and what is left', () => {
    expect(out).toMatch(/TOTAL +\$140\.00/);
    expect(out).toMatch(/Pagado +\$46\.67\n\s*Por pagar +\$93\.33/);
  });

  it('what is paid and what is left make the total', () => {
    expect(4667 + (TOTAL - 4667)).toBe(TOTAL);
    expect(order.totals.paid + order.totals.due).toBe(order.totals.total);
  });
});
