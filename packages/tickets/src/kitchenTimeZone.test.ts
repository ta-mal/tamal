import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { kitchenTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_KITCHEN, SAMPLE_OPEN_ORDER } from './samples';

// #1972 (part of #166): the sent time on a kitchen ticket is the clock of the location, not the
// clock of the tablet or the server that made the ticket.

const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

const lines = (SAMPLE_OPEN_ORDER.lines ?? []).filter(
  (line) => line.station_id === SAMPLE_KITCHEN.id,
);

// 20:40 UTC is 14:40 in Mexico City (UTC-6 in December) and 12:40 in Tijuana (UTC-8).
const SENT_AT = '2026-12-01T20:40:00Z';

function sentAtIn(timezone: string): string {
  return text(
    kitchenTicket({
      order: { ...SAMPLE_OPEN_ORDER, lines },
      station: SAMPLE_KITCHEN,
      lines,
      addition: false,
      sentAt: SENT_AT,
      context: { ...SAMPLE_CONTEXT, location: { ...SAMPLE_CONTEXT.location, timezone } },
    }),
  );
}

describe('the sent time on the kitchen ticket', () => {
  it("prints the location's clock, whatever the clock of the device", () => {
    expect(sentAtIn('America/Mexico_City')).toContain('14:40');
    expect(sentAtIn('America/Tijuana')).toContain('12:40');
    expect(sentAtIn('America/Tijuana')).not.toContain('14:40');
  });
});
