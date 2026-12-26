import type { Order, OrderLine } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { billTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_OPEN_ORDER } from './samples';

/**
 * #1618 (proposed, recommended default): the printed bill of a check prints its part of a dish
 * checks share ("1/2 <dish>" and that part's amount), and the rows still make the check's TOTAL.
 */
const printedAt = '2026-12-01T14:10:00-06:00';
const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
const CHECK_TWO = '00000000-0000-0000-0000-000000001002';

function shared(): { order: Order; dish: OrderLine } {
  const [one, botana] = (SAMPLE_OPEN_ORDER.lines ?? []).filter((x) => x.void == null);
  const first = SAMPLE_OPEN_ORDER.checks[0];
  if (!one || !botana || !first) throw new Error('no lines');
  const order = computeOrder({
    ...SAMPLE_OPEN_ORDER,
    discount: null,
    split_mode: 'by_item',
    checks: [
      { ...first, in_split: true },
      { ...first, id: CHECK_TWO, seq: 2, in_split: true },
    ],
    lines: [
      { ...one, check_id: first.id, discount: null, qty: '1' as OrderLine['qty'] },
      {
        ...botana,
        check_id: first.id,
        share_check_ids: [first.id, CHECK_TWO].sort(),
        discount: null,
        qty: '1' as OrderLine['qty'],
      },
    ],
  });
  const dish = order.lines?.[1];
  if (!dish) throw new Error('no dish');
  return { order, dish };
}

const money = (out: string, label: string): number => {
  const found = new RegExp(`${label} +\\$([\\d,]+)\\.(\\d\\d)`).exec(out);
  if (!found) throw new Error(`no ${label} row in\n${out}`);
  return Number((found[1] ?? '').replace(',', '')) * 100 + Number(found[2]);
};

describe('the printed bill of a check that shares a dish (#1618)', () => {
  it('prints the half of the shared dish on each check, and the rows make the TOTAL', () => {
    const { order, dish } = shared();
    const whole = dish.amounts.net;
    const halves = [Math.ceil(whole / 2), Math.floor(whole / 2)];
    for (const [checkId, half] of [
      [order.checks[0]?.id ?? '', halves[0] ?? 0],
      [CHECK_TWO, halves[1] ?? 0],
    ] as const) {
      const out = text(billTicket({ order, checkId, printedAt, context: SAMPLE_CONTEXT }));
      expect(money(out, `1/2 ${dish.name}`)).toBe(half);
      const check = order.checks.find((c) => c.id === checkId);
      expect(money(out, 'TOTAL')).toBe(check?.totals.total);
    }
  });

  it('prints the whole dish on the bill of the whole table', () => {
    const { order, dish } = shared();
    const out = text(billTicket({ order, printedAt, context: SAMPLE_CONTEXT }));
    expect(out).not.toContain(`1/2 ${dish.name}`);
    expect(money(out, `1 ${dish.name}`)).toBe(dish.amounts.gross);
  });
});
