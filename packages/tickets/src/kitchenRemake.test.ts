import { centavos, type Order, type OrderLine, type ShiftReport } from '@tamal/api-client';
import { composeTicket, type Ticket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { kitchenTicket, paper, shiftReportTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_KITCHEN, SAMPLE_OPEN_ORDER, SAMPLE_SHIFT_REPORT } from './samples';

// #1597: "Rehacer" on a sent dish prints a ticket the cook reads as a remake, not a second dish:
// REHACER on top, the dish as it was sent (its allergy too), and what changes in big letters.
// The corte counts the remakes with what the dishes thrown away cost.

const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

const [first] = (SAMPLE_OPEN_ORDER.lines ?? []).filter(
  (line) => line.station_id === SAMPLE_KITCHEN.id,
);
if (first === undefined) throw new Error('no sample line');

function remakeTicket(line: OrderLine, remake: Parameters<typeof kitchenTicket>[0]['remake']) {
  const order: Order = { ...SAMPLE_OPEN_ORDER, lines: [line] };
  return kitchenTicket({
    order,
    station: SAMPLE_KITCHEN,
    lines: [line],
    sentAt: '2026-12-01T13:50:00-06:00',
    context: SAMPLE_CONTEXT,
    ...(remake === undefined ? {} : { remake }),
  });
}

describe('the REHACER ticket (#1597)', () => {
  it('opens with REHACER, not ADICIÓN, and says what changes, why and who asked', () => {
    const sent = { ...first, sent_at: '2026-12-01T13:40:00-06:00' } as OrderLine;
    const ticket = remakeTicket(sent, {
      change: 'Sin cebolla',
      reason: 'Lo pidió el cliente',
      by: 'Ana',
    });
    const out = text(ticket);
    expect(out).toContain(paper.kitchen.remake);
    expect(out).not.toContain(paper.kitchen.addition);
    expect(out).toContain('CAMBIO: SIN CEBOLLA');
    expect(out).toContain('Motivo: Lo pidió el cliente');
    expect(out).toContain('Pidió: Ana');
    expect(out.indexOf('CAMBIO')).toBeGreaterThan(out.indexOf(first.name));
    expect(JSON.stringify(ticket.blocks)).toMatch(/"REHACER"[^}]*"invert":true/);
  });

  it("still prints the dish's allergy and its first note", () => {
    const allergic = {
      ...first,
      note: 'Bien dorado',
      allergy: { allergens: ['peanut'], other: false },
    } as OrderLine;
    const out = text(remakeTicket(allergic, { change: 'Sin cebolla', reason: null, by: null }));
    expect(out).toContain(paper.kitchen.allergyBanner);
    expect(out).toContain('ALERGIA: CACAHUATE');
    expect(out).toContain('BIEN DORADO');
    expect(out).not.toContain('Motivo:');
  });

  it('#1673: one that replaces a ticket still open says so under REHACER, in bold', () => {
    const ticket = remakeTicket(first, {
      change: 'Sin cebolla',
      reason: null,
      by: null,
      replaces: true,
    });
    const out = text(ticket);
    expect(out).toContain(paper.kitchen.remakeReplaces);
    expect(paper.kitchen.remakeReplaces).toBe('REEMPLAZA al anterior');
    expect(out.indexOf(paper.kitchen.remakeReplaces)).toBeGreaterThan(out.indexOf('REHACER'));
    expect(out.indexOf(paper.kitchen.remakeReplaces)).toBeLessThan(out.indexOf(first.name));
    expect(JSON.stringify(ticket.blocks)).toMatch(/"REEMPLAZA al anterior"[^}]*"bold":true/);
    const separate = text(remakeTicket(first, { change: 'Sin cebolla', reason: null, by: null }));
    expect(separate).not.toContain('REEMPLAZA');
  });

  it('with no change it still says REHACER', () => {
    const out = text(remakeTicket(first, { change: null, reason: null, by: 'Ana' }));
    expect(out).toContain(paper.kitchen.remake);
    expect(out).not.toContain('CAMBIO');
  });
});

describe('a remake reason in words (#1597, security review round 1)', () => {
  it('says the known codes and shows any other code as it came, never an inherited property', () => {
    expect(paper.kitchen.remakeReasonOf('mal_hecho')).toBe('Salió mal');
    expect(paper.kitchen.remakeReasonOf('constructor')).toBe('constructor');
    expect(paper.kitchen.remakeReasonOf('__proto__')).toBe('__proto__');
    expect(paper.kitchen.remakeReasonOf('otra_cosa')).toBe('otra_cosa');
  });
});

describe('the remakes on the corte (#1597)', () => {
  const corte = (report: Partial<ShiftReport>) =>
    text(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, ...report },
        printedAt: '2026-12-01T23:00:00-06:00',
        context: SAMPLE_CONTEXT,
      }),
    );

  it('prints the count and what the dishes cost, and those with no cost', () => {
    const out = corte({ remakes_count: 3, remakes_cost: centavos(12600), remakes_without_cost: 1 });
    expect(out).toMatch(/Rehechos \(3\), costo +\$126\.00/);
    expect(out).toContain('1 sin costo registrado');
  });

  it('prints nothing about remakes when there were none', () => {
    expect(corte({ remakes_count: 0 })).not.toContain('Rehechos');
  });
});
