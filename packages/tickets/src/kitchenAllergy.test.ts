import type { Order, OrderLine } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { kitchenTicket, paper } from './index';
import { SAMPLE_CONTEXT, SAMPLE_KITCHEN, SAMPLE_OPEN_ORDER } from './samples';

// #1547: a dish marked "Alergia" prints so nobody in the kitchen can miss it: a banner at the top
// of the ticket and the allergy under the dish, inverted (the printers have no red).

const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

const kitchenLines = (SAMPLE_OPEN_ORDER.lines ?? []).filter(
  (line) => line.station_id === SAMPLE_KITCHEN.id,
);

function ticketWith(lines: OrderLine[]): Ticket {
  const order: Order = { ...SAMPLE_OPEN_ORDER, lines };
  return kitchenTicket({
    order,
    station: SAMPLE_KITCHEN,
    lines,
    addition: false,
    sentAt: '2026-12-01T13:40:00-06:00',
    context: SAMPLE_CONTEXT,
  });
}

describe('a dish with an allergy on the kitchen ticket (#1547)', () => {
  const [first, second] = kitchenLines;
  if (first === undefined || second === undefined) throw new Error('no sample lines');

  it('prints the banner and the allergens under the dish, inverted', () => {
    const allergic = { ...first, allergy: { allergens: ['peanut', 'sesame'], other: false } };
    const ticket = ticketWith([allergic as OrderLine, second]);
    const out = text(ticket);
    expect(out).toContain(paper.kitchen.allergyBanner);
    expect(out).toContain('ALERGIA: CACAHUATE, AJONJOLÍ');
    // Under its own dish, before the next one.
    const dish = out.indexOf(first.name);
    const mark = out.indexOf('ALERGIA: CACAHUATE');
    expect(dish).toBeGreaterThanOrEqual(0);
    expect(mark).toBeGreaterThan(dish);
    expect(mark).toBeLessThan(out.indexOf(second.name, dish + first.name.length));
    const blocks = JSON.stringify(ticket.blocks);
    expect(blocks).toMatch(/ALERGIA: CACAHUATE, AJONJOLÍ[^}]*"invert":true/);
  });

  // #1775 (waiter loop r39): the bar names what the waiter typed, never "otra (ver nota)".
  it('"otra" with a note prints the allergen itself in the bar, and the note once', () => {
    const allergic: OrderLine = {
      ...first,
      note: 'Cacahuate',
      allergy: { allergens: [], other: true },
    };
    const out = text(ticketWith([allergic]));
    expect(out).toContain('ALERGIA: CACAHUATE');
    expect(out).not.toContain('OTRA (VER NOTA)');
    expect(out).not.toContain('** CACAHUATE **');
  });

  it('"otra" with no note still sends the cook to ask', () => {
    const allergic: OrderLine = {
      ...first,
      note: null,
      allergy: { allergens: ['milk'], other: true },
    };
    expect(text(ticketWith([allergic]))).toContain('ALERGIA: LECHE Y OTRA (VER NOTA)');
  });

  it('a table allergy prints the banner and goes under every dish of the ticket', () => {
    const table = {
      id: '00000000-0000-0000-0000-0000000000a1',
      kind: 'table_allergy',
      at: '2026-12-01T13:30:00-06:00',
      by: first.created_by,
      device_id: first.device_id,
      note: 'Fresa',
      data: { allergens: ['peanut'] },
    } as const;
    const order: Order = { ...SAMPLE_OPEN_ORDER, lines: [first, second], events: [table] };
    const out = text(
      kitchenTicket({
        order,
        station: SAMPLE_KITCHEN,
        lines: [first, second],
        addition: false,
        sentAt: '2026-12-01T13:40:00-06:00',
        context: SAMPLE_CONTEXT,
      }),
    );
    expect(out).toContain(paper.kitchen.allergyBanner);
    expect(out.split('ALERGIA: CACAHUATE, FRESA')).toHaveLength(3);
  });

  // #1775 review: a forged mark whose codes are an object's own keys never breaks the ticket,
  // and the real allergy on it still prints.
  it('a table mark with codes like "constructor" still prints the real allergy', () => {
    const forged = {
      id: '00000000-0000-0000-0000-0000000000a2',
      kind: 'table_allergy',
      at: '2026-12-01T13:30:00-06:00',
      by: first.created_by,
      device_id: first.device_id,
      note: null,
      data: { allergens: ['constructor', '__proto__', 'toString', 'peanut'] },
    } as const;
    const order: Order = { ...SAMPLE_OPEN_ORDER, lines: [first], events: [forged] };
    const out = text(
      kitchenTicket({
        order,
        station: SAMPLE_KITCHEN,
        lines: [first],
        addition: false,
        sentAt: '2026-12-01T13:40:00-06:00',
        context: SAMPLE_CONTEXT,
      }),
    );
    expect(out).toContain('ALERGIA: CACAHUATE');
  });

  it('a "NO PREPARAR" slip of a marked table rings no alarm: nothing is cooked', () => {
    const mark = {
      id: '00000000-0000-0000-0000-0000000000a3',
      kind: 'table_allergy',
      at: '2026-12-01T13:30:00-06:00',
      by: first.created_by,
      device_id: first.device_id,
      note: null,
      data: { allergens: ['peanut'] },
    } as const;
    const order: Order = { ...SAMPLE_OPEN_ORDER, lines: [first], events: [mark] };
    const out = text(
      kitchenTicket({
        order,
        station: SAMPLE_KITCHEN,
        lines: [],
        voided: [first],
        addition: false,
        sentAt: '2026-12-01T13:40:00-06:00',
        context: SAMPLE_CONTEXT,
      }),
    );
    expect(out).not.toContain(paper.kitchen.allergyBanner);
    expect(out).not.toContain('ALERGIA:');
  });

  it('a ticket with no allergy has no banner', () => {
    expect(text(ticketWith([first, second]))).not.toContain(paper.kitchen.allergyBanner);
  });

  it('a voided dish under "NO PREPARAR" carries no allergy: nothing of it is cooked', () => {
    const voided = {
      ...first,
      allergy: { allergens: ['peanut'], other: false },
      void: { at: '2026-12-01T13:45:00-06:00', by: first.created_by, reason_code: 'error' },
    } as OrderLine;
    const ticket = kitchenTicket({
      order: { ...SAMPLE_OPEN_ORDER, lines: [voided] },
      station: SAMPLE_KITCHEN,
      lines: [],
      voided: [voided],
      addition: true,
      sentAt: '2026-12-01T13:46:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    const out = text(ticket);
    expect(out).toContain(first.name);
    expect(out).not.toContain('ALERGIA');
  });
});
