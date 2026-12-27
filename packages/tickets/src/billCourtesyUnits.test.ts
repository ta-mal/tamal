import type { Order, OrderLine } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { billTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_SPLIT_ORDER } from './samples';

/**
 * #1744 (proposed, recommended default "cortesia-por-plato"): the bill of a table where 1 of 2
 * Gringas came back cold says the courtesy is for one of them, not the whole line.
 */
const printedAt = '2026-12-01T14:10:00-06:00';
const sample = SAMPLE_SPLIT_ORDER.lines?.[0];
if (sample === undefined) throw new Error('no sample line');
const first: OrderLine = sample;

function printed(qty: number | null): string {
  const gringas: OrderLine = {
    ...first,
    qty: '2' as OrderLine['qty'],
    discount: {
      kind: 'courtesy',
      ...(qty === null ? {} : { qty }),
      at: '2026-12-01T14:00:00-06:00',
      by: first.created_by,
      reason_code: 'complaint',
    },
  };
  const order: Order = computeOrder({
    ...SAMPLE_SPLIT_ORDER,
    split_mode: 'none',
    discount: null,
    payments: [],
    checks: SAMPLE_SPLIT_ORDER.checks.slice(0, 1).map((c) => ({ ...c, equal_part: null })),
    lines: [{ ...gringas, check_id: SAMPLE_SPLIT_ORDER.checks[0]?.id ?? '' }],
  });
  return ticketToText(
    composeTicket(billTicket({ order, printedAt, context: SAMPLE_CONTEXT }), {
      columns: 48,
      codePage: 'cp850',
    }),
  ).join('\n');
}

describe('a courtesy on some of a dish’s units on the bill (#1744)', () => {
  it('prints "Cortesía 1 de 2" with one unit taken off', () => {
    expect(printed(1)).toMatch(/Cortes.a 1 de 2 +-\$65\.00/);
  });

  it('a whole courtesy still prints "Cortesía" with the line taken off', () => {
    const text = printed(null);
    expect(text).toMatch(/Cortes.a +-\$130\.00/);
    expect(text).not.toMatch(/de 2/);
  });
});
