import { centavos, type Order, type Payment } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { billTicket, receiptTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_OPEN_ORDER, SAMPLE_SPLIT_ORDER } from './samples';

const text = (ticket: Ticket, columns = 48) =>
  ticketToText(composeTicket(ticket, { columns, codePage: 'cp850' })).join('\n');

const printedAt = '2026-12-01T14:10:00-06:00';

/** A cash payment of `amount` centavos on `order`'s check number `seq`. */
function pay(order: Order, seq: number, amount: number): Order {
  const check = order.checks.find((each) => each.seq === seq);
  if (check === undefined) throw new Error(`no check ${String(seq)}`);
  const payment: Payment = {
    id: `00000000-0000-7000-8000-9${String(amount).padStart(11, '0')}`,
    check_id: check.id,
    method: 'cash',
    amount: centavos(amount),
    created_at: printedAt,
    created_by: order.opened_by,
    device_id: order.device_id,
    shift_id: '00000000-0000-7000-8000-000000000005',
  };
  return computeOrder({ ...order, payments: [...(order.payments ?? []), payment] });
}

describe('the printed bill after a part payment says Pagado and Por pagar, like the screen (#1266)', () => {
  it('an unsplit order paid in part prints what is paid and what is left', () => {
    const order = pay(SAMPLE_OPEN_ORDER, 1, 10000);
    const out = text(billTicket({ order, printedAt, context: SAMPLE_CONTEXT }));
    const left = order.totals.total - 10000;
    expect(out).toMatch(/Pagado +\$100\.00/);
    expect(out).toContain(`Por pagar`);
    expect(out).toMatch(
      new RegExp(
        `Por pagar +\\$${(left / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`.replace(
          /\./g,
          '\\.',
        ),
      ),
    );
    // After the total, before the tip suggestions or the QR.
    expect(out.indexOf('TOTAL')).toBeLessThan(out.indexOf('Pagado'));
  });

  it('an order nobody paid prints neither', () => {
    const out = text(billTicket({ order: SAMPLE_OPEN_ORDER, printedAt, context: SAMPLE_CONTEXT }));
    expect(out).not.toContain('Pagado');
    expect(out).not.toContain('Por pagar');
  });

  it('the bill of a paid check of a split says paid and nothing left; its sibling says neither', () => {
    const open = computeOrder({
      ...SAMPLE_SPLIT_ORDER,
      payments: [],
      status: 'open',
      closed_at: null,
    });
    const first = open.checks.find((each) => each.seq === 1);
    if (first === undefined) throw new Error('no check 1');
    const order = pay(open, 1, first.totals.total);
    const one = text(billTicket({ order, checkId: first.id, printedAt, context: SAMPLE_CONTEXT }));
    expect(one).toMatch(/Pagado +\$/);
    expect(one).toMatch(/Por pagar +\$0\.00/);
    const second = order.checks.find((each) => each.seq === 2);
    if (second === undefined) throw new Error('no check 2');
    const two = text(billTicket({ order, checkId: second.id, printedAt, context: SAMPLE_CONTEXT }));
    expect(two).not.toContain('Pagado');
    expect(two).not.toContain('Por pagar');
  });

  it('the receipt is unchanged: its own Pagado / Por pagar rule stays', () => {
    const order = pay(SAMPLE_OPEN_ORDER, 1, 10000);
    const out = text(receiptTicket({ order, printedAt, context: SAMPLE_CONTEXT }));
    expect(out.match(/Pagado/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
