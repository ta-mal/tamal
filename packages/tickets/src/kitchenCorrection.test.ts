import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { allergyClearTicket, paper } from './index';
import { SAMPLE_CONTEXT, SAMPLE_KITCHEN, SAMPLE_OPEN_ORDER } from './samples';

// TM-2089 (proposed, recommended default, waiter loop r111): a table's allergy a manager took off
// after Enviar prints a correction slip at every station that got a dish.

const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

const slip = (clear: { allergens: string[]; others: string[] }, authorizedBy: string | null) =>
  allergyClearTicket({
    order: SAMPLE_OPEN_ORDER,
    station: SAMPLE_KITCHEN,
    clear,
    authorizedBy,
    sentAt: '2026-12-01T13:40:00-06:00',
    context: SAMPLE_CONTEXT,
  });

describe('the allergy correction slip (TM-2089)', () => {
  it('opens with the station, an inverted CORRECCIÓN, the table and the folio', () => {
    const ticket = slip({ allergens: ['tree_nuts'], others: [] }, null);
    const out = text(ticket);
    expect(out).toContain('C O C I N A');
    expect(out).toContain('CORRECCIÓN');
    expect(out).toContain('M e s a   4');
    expect(out).toContain(SAMPLE_OPEN_ORDER.folio);
    expect(out).toContain('13:40');
    expect(JSON.stringify(ticket.blocks)).toMatch(/CORRECCIÓN[^}]*"invert":true/);
    expect(ticket.kind).toBe('kitchen');
  });

  it('says what is taken off: allergen names and typed words, joined with commas', () => {
    const out = text(slip({ allergens: ['tree_nuts', 'peanut'], others: ['Fresa'] }, null));
    expect(out).toContain('SIN ALERGIA A NUECES, CACAHUATE, FRESA');
    expect(paper.kitchen.correctionOf(['Nueces'])).toBe('CORRECCIÓN: sin alergia a Nueces');
  });

  it('names the manager who allowed it, and a code it does not know as written', () => {
    const manager = SAMPLE_CONTEXT.staff[Object.keys(SAMPLE_CONTEXT.staff)[0] ?? ''] ?? '';
    const id = Object.keys(SAMPLE_CONTEXT.staff)[0] ?? '';
    const out = text(slip({ allergens: ['kiwi_x'], others: [] }, id));
    expect(out).toContain(`Autorizó: ${manager}`);
    expect(out).toContain('KIWI_X');
    expect(text(slip({ allergens: ['milk'], others: [] }, null))).not.toContain('Autorizó');
  });
});
