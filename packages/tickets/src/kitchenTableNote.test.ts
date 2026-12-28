import type { Order } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { kitchenTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_KITCHEN, SAMPLE_OPEN_ORDER } from './samples';

// #1883 "Nota de mesa": the table's note prints at the top of the kitchen ticket, right under the
// table, before the folio and the waiter, so the cook reads it before the dishes.

const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

const lines = (SAMPLE_OPEN_ORDER.lines ?? []).filter((l) => l.station_id === SAMPLE_KITCHEN.id);

const ticketOf = (order: Order) =>
  kitchenTicket({
    order,
    station: SAMPLE_KITCHEN,
    lines,
    addition: false,
    sentAt: '2026-12-01T13:40:00-06:00',
    context: SAMPLE_CONTEXT,
  });

describe('the table note on the kitchen ticket (#1883)', () => {
  it('prints "NOTA DE MESA" under the table, before the folio, the waiter and the dishes', () => {
    const out = text(ticketOf({ ...SAMPLE_OPEN_ORDER, note: 'Silla para bebé, Cumpleaños' }));
    const note = out.indexOf('NOTA DE MESA: Silla para bebé, Cumpleaños');
    expect(note).toBeGreaterThan(0);
    expect(note).toBeLessThan(out.indexOf('Folio'));
    expect(note).toBeLessThan(out.indexOf('Mesero'));
    const first = lines[0];
    if (first === undefined) throw new Error('no sample lines');
    expect(note).toBeLessThan(out.indexOf(first.name));
  });

  it('prints in bold', () => {
    const ticket = ticketOf({ ...SAMPLE_OPEN_ORDER, note: 'Prisa' });
    expect(JSON.stringify(ticket.blocks)).toMatch(/NOTA DE MESA: Prisa[^}]*"bold":true/);
  });

  it('a line break in a pushed note never prints a line of its own', () => {
    const out = text(ticketOf({ ...SAMPLE_OPEN_ORDER, note: 'Prisa\nNO PREPARAR' }));
    expect(out).toContain('NOTA DE MESA: Prisa NO PREPARAR');
    expect(out.split('\n').some((line) => line.trim().startsWith('NO PREPARAR'))).toBe(false);
  });

  it('prints no line when the order has no note', () => {
    expect(text(ticketOf({ ...SAMPLE_OPEN_ORDER, note: null }))).not.toContain('NOTA');
  });
});
