import type { OrderLine } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { billTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_OPEN_ORDER } from './samples';

/**
 * #2135 (waiter loop r125): the owner renamed a dish while the table had it. The printed bill
 * names one dish of one price with the newest name a line of it took (the menu's now), so the
 * guest never reads one plate as two dishes; another price stays its own name.
 */
const printedAt = '2026-12-29T14:10:00-06:00';
const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

function renamed(price?: number) {
  const [dish] = (SAMPLE_OPEN_ORDER.lines ?? []).filter((x) => x.void == null);
  if (!dish) throw new Error('no line');
  const before: OrderLine = {
    ...dish,
    id: '00000000-0000-0000-0000-00000000a001',
    name: 'Gringa de pastor',
    discount: null,
    qty: '1' as OrderLine['qty'],
    created_at: '2026-12-29T20:00:00Z',
  };
  const after: OrderLine = {
    ...before,
    id: '00000000-0000-0000-0000-00000000a002',
    name: 'Gringa de pastor con queso',
    price: (price ?? before.price) as OrderLine['price'],
    created_at: '2026-12-29T20:05:00Z',
  };
  return computeOrder({ ...SAMPLE_OPEN_ORDER, discount: null, lines: [before, after] });
}

describe('a renamed dish on the printed bill (#2135)', () => {
  it('prints the newest name for every line of the dish at that price', () => {
    const bill = text(billTicket({ order: renamed(), printedAt, context: SAMPLE_CONTEXT }));
    expect(bill.match(/Gringa de pastor con queso/g)).toHaveLength(2);
    expect(bill).not.toMatch(/Gringa de pastor(?! con queso)/);
  });

  it('another price of the dish keeps its own name', () => {
    const bill = text(billTicket({ order: renamed(1), printedAt, context: SAMPLE_CONTEXT }));
    expect(bill).toMatch(/Gringa de pastor(?! con queso)/);
    expect(bill).toMatch(/Gringa de pastor con queso/);
  });

  it('two dishes not on the menu at one price keep their own names (#1930)', () => {
    const order = renamed();
    const [pastel, vino] = order.lines ?? [];
    if (!pastel || !vino) throw new Error('no lines');
    const offMenu = computeOrder({
      ...order,
      lines: [
        { ...pastel, name: 'Pastel de la casa' },
        { ...vino, name: 'Vino tinto' },
      ],
    });
    const context = { ...SAMPLE_CONTEXT, offMenuItems: new Set([pastel.menu_item_id]) };
    const bill = text(billTicket({ order: offMenu, printedAt, context }));
    expect(bill).toMatch(/Pastel de la casa/);
    expect(bill.match(/Vino tinto/g)).toHaveLength(1);
  });
});
