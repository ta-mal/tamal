import { centavos } from '@tamal/api-client';
import { blank, center, row, rule, text, type Ticket } from '@tamal/escpos';
import { formatCentavos, formatDateTime } from './format';
import { paper } from './strings';

/**
 * The test print of the printer setup screen ("prueba de impresión"). It is made to answer,
 * on paper, the questions a person has while setting a printer up: do accents print, is the
 * paper width right, do the columns line up, does it cut.
 */
export interface TestTicketInput {
  /** The name the person gave the printer. */
  printerName: string;
  /** One line that says how the printer is set: "Epson · 80 mm · 42 columnas · PC850". */
  settings: string;
  /** Characters per line of the printer: the ruler is exactly that long. */
  columns: number;
  printedAt: string;
  timeZone: string;
}

/** "1234567890123..." as long as the paper is wide: each character is one column. */
function ruler(columns: number): string {
  return Array.from({ length: columns }, (_, i) => String((i + 1) % 10)).join('');
}

export function testTicket(input: TestTicketInput): Ticket {
  return {
    kind: 'test',
    title: paper.test.title(input.printerName),
    blocks: [
      center(paper.test.heading, { bold: true, size: 'tall' }),
      center(input.printerName, { bold: true }),
      center(input.settings),
      center(formatDateTime(input.printedAt, input.timeZone)),
      rule(),
      text(paper.test.accents),
      text(paper.test.sample.toLocaleUpperCase('es-MX'), { bold: true }),
      rule(),
      text(ruler(input.columns)),
      text(paper.test.rulerHelp),
      rule(),
      row(paper.test.amount, formatCentavos(centavos(123450))),
      center(paper.test.big, { size: 'big', bold: true }),
      center(paper.test.inverted, { invert: true, bold: true }),
      rule(),
      text(paper.test.end),
      blank(),
    ],
    beep: true,
    copyLabel: paper.copy,
  };
}
