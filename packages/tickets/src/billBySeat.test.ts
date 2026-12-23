import { centavos, type Order, type OrderLine, type Payment } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { computeOrder, totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { billTicket, paper } from './index';
import { SAMPLE_CONTEXT, SAMPLE_OPEN_ORDER } from './samples';

/**
 * #1369 items 1 and 6: the printed bill of a check of a split by seat. The IVA label reads the
 * check's own dishes and the shared ones; a part payment prints Pagado and Por pagar that make
 * the check's TOTAL, next to the "Compartido entre N" row.
 */
const printedAt = '2026-12-01T14:10:00-06:00';
const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
const CHECK_TWO = '00000000-0000-0000-0000-000000001002';

/** Seat 1 and seat 2 each have a dish; a third dish has no seat. `sharedRate` is its IVA rate. */
function bySeat(sharedRate: string): Order {
  const [one, two, shared] = (SAMPLE_OPEN_ORDER.lines ?? []).filter((x) => x.void == null);
  if (!one || !two || !shared) throw new Error('no lines');
  const first = SAMPLE_OPEN_ORDER.checks[0];
  if (!first) throw new Error('no check');
  const as = (x: OrderLine, seat: number | null, check: string, rate: string): OrderLine => ({
    ...x,
    seat,
    check_id: check,
    tax_rate: rate as OrderLine['tax_rate'],
  });
  return computeOrder({
    ...SAMPLE_OPEN_ORDER,
    split_mode: 'by_seat',
    checks: [
      { ...first, in_split: true },
      { ...first, id: CHECK_TWO, seq: 2, in_split: true },
    ],
    lines: [
      as(one, 1, first.id, '0.16'),
      as(two, 2, CHECK_TWO, '0.16'),
      as(shared, null, first.id, sharedRate),
    ],
  });
}

function pay(order: Order, checkId: string, amount: number): Order {
  const payment: Payment = {
    id: '00000000-0000-7000-8000-900000000001',
    check_id: checkId,
    method: 'cash',
    amount: centavos(amount),
    created_at: printedAt,
    created_by: order.opened_by,
    device_id: order.device_id,
    shift_id: '00000000-0000-7000-8000-000000000005',
  };
  return computeOrder({ ...order, payments: [...(order.payments ?? []), payment] });
}

const billOf = (order: Order, checkId: string) =>
  text(billTicket({ order, checkId, printedAt, context: SAMPLE_CONTEXT }));

describe('the IVA label of a check split by seat (#1369 item 1)', () => {
  it('names the rate when its own dishes and the shared ones have the same', () => {
    const order = bySeat('0.16');
    expect(billOf(order, CHECK_TWO)).toContain(paper.bill.taxAt('16%'));
  });

  it('is the plain label when a shared dish has another rate than the check', () => {
    const order = bySeat('0.08');
    const out = billOf(order, CHECK_TWO);
    expect(out).not.toContain(paper.bill.taxAt('16%'));
    expect(out).toContain(paper.bill.tax);
  });
});

describe('a check of a split by seat paid in part (#1369 item 6)', () => {
  it('prints Compartido, Pagado and Por pagar, and the last two make the TOTAL', () => {
    const order = pay(bySeat('0.16'), CHECK_TWO, 1000);
    const check = order.checks.find((c) => c.id === CHECK_TWO);
    if (!check) throw new Error('no check');
    expect(totalsMatch(order)).toBe(true);
    const out = billOf(order, CHECK_TWO);
    const money = (label: string): number => {
      const found = new RegExp(`${label} +\\$([\\d,]+)\\.(\\d\\d)`).exec(out);
      if (!found) throw new Error(`no ${label} row`);
      return Number((found[1] ?? '').replace(',', '')) * 100 + Number(found[2]);
    };
    expect(out).toContain(paper.bill.sharedPart(2));
    expect(money('Pagado')).toBe(1000);
    expect(money('TOTAL')).toBe(check.totals.total);
    expect(money('Pagado') + money('Por pagar')).toBe(money('TOTAL'));
  });
});
