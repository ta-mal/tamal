import { testTicket } from '@tamal/tickets';
import { text, type Ticket } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { lineClass, pageLines, pageText, PAPER_COLUMNS } from './browserLayout';

const ticket: Ticket = {
  kind: 'kitchen',
  title: 'Comanda Cocina · Mesa 4',
  copyLabel: 'COPIA',
  blocks: [
    text('MESA 4', { bold: true, size: 'big', align: 'center' }),
    text('2 x Taco de piña con mucha cebolla y cilantro y salsa verde de la casa'),
    text('Niño: ñandú, árbol, café', { invert: true }),
  ],
};

describe('browser page layout', () => {
  it('never lays a line wider than the 80 mm page holds', () => {
    for (const line of pageLines(ticket)) {
      const cells = line.size === 'wide' || line.size === 'big' ? 2 : 1;
      expect((line.pad + Array.from(line.text).length) * cells).toBeLessThanOrEqual(PAPER_COLUMNS);
    }
  });

  it('keeps the ñ and the accents', () => {
    expect(pageText(ticket)).toContain('Niño: ñandú, árbol, café');
  });

  it('classes a line by its style', () => {
    const lines = pageLines(ticket);
    expect(lines.map(lineClass)).toEqual([
      'pl pl-bold pl-tall pl-wide',
      ...lines.slice(1, -1).map(() => 'pl'),
      'pl pl-invert',
    ]);
  });

  it('prints the test page with its ruler as long as the paper is wide', () => {
    const page = pageText(
      testTicket({
        printerName: 'Navegador',
        settings: 's',
        columns: PAPER_COLUMNS,
        printedAt: '2026-12-22T12:00:00Z',
        timeZone: 'America/Mexico_City',
      }),
    );
    expect(page).toContain('1234567890'.repeat(4) + '12');
  });
});
