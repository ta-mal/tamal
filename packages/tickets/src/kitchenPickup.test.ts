import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { kitchenTicket, paper } from './index';
import { SAMPLE_CONTEXT, SAMPLE_KITCHEN, SAMPLE_OPEN_ORDER } from './samples';

// #1649: a take-out for later prints the time the guest comes, so the cook plans the dish.

const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

const lines = (SAMPLE_OPEN_ORDER.lines ?? []).filter(
  (line) => line.station_id === SAMPLE_KITCHEN.id,
);

function ticketWith(pickupClock?: string | null): Ticket {
  return kitchenTicket({
    order: { ...SAMPLE_OPEN_ORDER, lines },
    station: SAMPLE_KITCHEN,
    lines,
    addition: false,
    sentAt: '2026-12-01T13:25:00-06:00',
    context: SAMPLE_CONTEXT,
    ...(pickupClock === undefined ? {} : { pickupClock }),
  });
}

describe('the pickup time on the kitchen ticket (#1649)', () => {
  it('prints RECOGE and the time under the header, before the dishes', () => {
    const out = text(ticketWith('13:40'));
    expect(out).toContain('RECOGE 13:40');
    expect(out).toContain(paper.kitchen.pickup('13:40'));
    expect(out.indexOf('RECOGE 13:40')).toBeLessThan(out.indexOf(lines[0]?.name ?? '?'));
  });

  it('prints nothing for an order with no pickup time', () => {
    expect(text(ticketWith())).not.toContain('RECOGE');
    expect(text(ticketWith(null))).not.toContain('RECOGE');
  });
});
