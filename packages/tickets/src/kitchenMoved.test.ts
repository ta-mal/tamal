import type { Order, OrderLine } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { kitchenTicket, paper } from './index';
import { SAMPLE_BAR, SAMPLE_CONTEXT, SAMPLE_KITCHEN, SAMPLE_OPEN_ORDER } from './samples';

// #1811: a dish the cook moved with "Pasar a…" prints at its new station as that station's own
// ticket: "PASÓ DE COCINA" on top in place of ADICIÓN, the dish as it was sent, its note too.

const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

const [first] = (SAMPLE_OPEN_ORDER.lines ?? []).filter(
  (line) => line.station_id === SAMPLE_KITCHEN.id,
);
if (first === undefined) throw new Error('no sample line');

function movedTicket(line: OrderLine, movedFrom: string | undefined) {
  const order: Order = { ...SAMPLE_OPEN_ORDER, lines: [line] };
  return kitchenTicket({
    order,
    station: SAMPLE_BAR,
    lines: [line],
    sentAt: '2026-12-01T13:50:00-06:00',
    context: SAMPLE_CONTEXT,
    ...(movedFrom === undefined ? {} : { movedFrom }),
  });
}

describe('the ticket of a dish moved to another station (#1811)', () => {
  it('opens with PASÓ DE COCINA in inverse, not ADICIÓN, and keeps the note', () => {
    const sent = { ...first, note: 'Bien fría', sent_at: '2026-12-01T13:40:00-06:00' } as OrderLine;
    const ticket = movedTicket(sent, 'Cocina');
    const out = text(ticket);
    expect(out).toContain('PASÓ DE COCINA');
    expect(out).not.toContain(paper.kitchen.addition);
    expect(out).toContain(first.name);
    expect(out).toContain('BIEN FRÍA');
    expect(JSON.stringify(ticket.blocks)).toMatch(/"PASÓ DE COCINA"[^}]*"invert":true/);
  });

  it('says DE OTRA ESTACIÓN when the station it came from is not known here', () => {
    const sent = { ...first, sent_at: '2026-12-01T13:40:00-06:00' } as OrderLine;
    expect(text(movedTicket(sent, ''))).toContain('DE OTRA ESTACIÓN');
  });
});
