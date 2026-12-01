import path from 'node:path';
import type { Centavos, Order } from '@tamal/api-client';
import {
  cellsPerLine,
  composeTicket,
  decodeByte,
  encodeTicket,
  type PrinterProfile,
  resolveProfile,
  type Ticket,
  ticketToText,
} from '@tamal/escpos';
import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import {
  billTicket,
  formatCentavos,
  kitchenTicket,
  paper,
  receiptTicket,
  shiftReportTicket,
  testTicket,
} from './index';
import {
  SAMPLE_CONTEXT,
  SAMPLE_KITCHEN,
  SAMPLE_OPEN_ORDER,
  SAMPLE_PAID_ORDER,
  SAMPLE_SHIFT_REPORT,
  SAMPLE_SPLIT_ORDER,
  SAMPLE_TICKETS,
  type SampleTicketId,
} from './samples';

/**
 * The templates against saved paper: for each ticket and each printer, the exact bytes sent
 * (`__golden__/*.hex`) and the lines as a person reads them (`__golden__/*.txt`, which is
 * also what the on-screen preview shows). A change to a template, to the layout or to the
 * encoder shows up as a diff of those files; `vitest -u` accepts it.
 */

const PROFILES: Readonly<Record<string, PrinterProfile>> = {
  // 80 mm, 48 columns: most 80 mm printers.
  'generic-80': resolveProfile({ model: 'generic', paper: 80 }),
  // 58 mm, 32 columns: the small ones.
  'generic-58': resolveProfile({ model: 'generic', paper: 58 }),
  // 80 mm, 42 columns, with a cash drawer on pin 2: an Epson TM-T88.
  'epson-80': resolveProfile({ model: 'epson', paper: 80, beeper: 'builtin' }),
  // A Star printer in its own command mode, with its buzzer.
  'star-80': resolveProfile({ model: 'star-line', paper: 80, beeper: 'builtin' }),
};

const TEST_PAGE = (profile: PrinterProfile): Ticket =>
  testTicket({
    printerName: 'Cocina',
    settings: `${profile.paper} mm · ${profile.columns} columnas · ${profile.codePage}`,
    columns: profile.columns,
    printedAt: '2026-12-01T13:42:00-06:00',
    timeZone: 'America/Mexico_City',
  });

const hexDump = (bytes: Uint8Array): string => {
  const rows: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    rows.push([...bytes.slice(i, i + 16)].map((b) => b.toString(16).padStart(2, '0')).join(' '));
  }
  return `${rows.join('\n')}\n`;
};

const golden = (name: string) => path.join(import.meta.dirname, '__golden__', name);

const SAMPLE_IDS = Object.keys(SAMPLE_TICKETS) as SampleTicketId[];

describe('the sample documents', () => {
  it.each([
    ['open', SAMPLE_OPEN_ORDER],
    ['paid', SAMPLE_PAID_ORDER],
    ['split', SAMPLE_SPLIT_ORDER],
  ] as [string, Order][])('the %s order carries the amounts the money rules give', (_, order) => {
    expect(totalsMatch(order)).toBe(true);
  });

  it('the paid orders owe nothing', () => {
    expect(SAMPLE_PAID_ORDER.totals.due).toBe(0);
    expect(SAMPLE_SPLIT_ORDER.totals.due).toBe(0);
    expect(SAMPLE_SPLIT_ORDER.checks.map((check) => check.status)).toEqual([
      'paid',
      'paid',
      'paid',
    ]);
  });
});

describe.each(Object.entries(PROFILES))('on %s', (profileName, profile) => {
  const tickets: [string, Ticket][] = [
    ...SAMPLE_IDS.map((id): [string, Ticket] => [id, SAMPLE_TICKETS[id]()]),
    ['testPage', TEST_PAGE(profile)],
  ];

  it.each(tickets)('%s prints these lines', async (name, ticket) => {
    const lines = ticketToText(composeTicket(ticket, profile));
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot(golden(`${name}.${profileName}.txt`));
  });

  it.each(tickets)('%s is these bytes', async (name, ticket) => {
    await expect(hexDump(encodeTicket(ticket, profile))).toMatchFileSnapshot(
      golden(`${name}.${profileName}.hex`),
    );
  });

  it.each(tickets)('%s never prints past the edge of the paper', (_, ticket) => {
    for (const line of composeTicket(ticket, profile).lines) {
      const width = line.pad + Array.from(line.text).length;
      expect(width, line.text).toBeLessThanOrEqual(cellsPerLine(profile.columns, line.size));
    }
  });

  it.each(tickets)('%s sends one byte per printed character', (_, ticket) => {
    const composed = composeTicket(ticket, profile);
    const printed = composed.lines.map((line) => ' '.repeat(line.pad) + line.text).join('\n');
    const bytes = encodeTicket(ticket, profile);
    // Every character of every line is in the job, in order, as its code page byte.
    const decoded = [...bytes].map((byte) => decodeByte(byte, profile.codePage)).join('');
    let from = 0;
    for (const line of printed.split('\n').filter((each) => each.trim() !== '')) {
      const found = decoded.indexOf(line.trimStart(), from);
      expect(found, line).toBeGreaterThanOrEqual(0);
      from = found + line.trimStart().length;
    }
  });
});

describe('the same ticket on a narrower printer', () => {
  it.each(SAMPLE_IDS)('%s fits every column count a printer can have', (id) => {
    for (const columns of [30, 32, 42, 48]) {
      const composed = composeTicket(SAMPLE_TICKETS[id](), { columns, codePage: 'cp850' });
      for (const line of composed.lines) {
        expect(line.pad + Array.from(line.text).length).toBeLessThanOrEqual(
          cellsPerLine(columns, line.size),
        );
      }
    }
  });
});

/** Every amount anywhere in a document, as it would be printed. */
function amountsIn(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === 'number' && Number.isInteger(value)) {
    found.add(formatCentavos(value as Centavos));
  } else if (Array.isArray(value)) {
    for (const each of value) amountsIn(each, found);
  } else if (typeof value === 'object' && value !== null) {
    for (const each of Object.values(value)) amountsIn(each, found);
  }
  return found;
}

function printedAmounts(ticket: Ticket): string[] {
  const lines = ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' }));
  return lines.flatMap((line) => line.match(/-?\$[\d,]+\.\d\d/g) ?? []);
}

describe('money on paper', () => {
  it.each([
    ['bill', SAMPLE_TICKETS.bill(), SAMPLE_OPEN_ORDER],
    ['receipt', SAMPLE_TICKETS.receipt(), SAMPLE_PAID_ORDER],
    ['receipt of a split order', SAMPLE_TICKETS.receiptSplit(), SAMPLE_SPLIT_ORDER],
    ['receipt of one check', SAMPLE_TICKETS.receiptCheck(), SAMPLE_SPLIT_ORDER],
    ['shift report', SAMPLE_TICKETS.shiftReport(), SAMPLE_SHIFT_REPORT],
  ] as [string, Ticket, unknown][])(
    'the %s prints only amounts that are on the document',
    (_, ticket, document) => {
      const onDocument = amountsIn(document);
      const printed = printedAmounts(ticket);
      expect(printed.length).toBeGreaterThan(3);
      // A discount is on the document as a positive amount and printed with a minus in front.
      for (const amount of printed) {
        expect(onDocument.has(amount) || onDocument.has(amount.replace(/^-/, '')), amount).toBe(
          true,
        );
      }
    },
  );

  it('a kitchen ticket has no prices', () => {
    for (const id of ['kitchen', 'kitchenAddition', 'kitchenVoid'] as const) {
      expect(printedAmounts(SAMPLE_TICKETS[id]())).toEqual([]);
    }
  });

  it('prints a tip suggestion only when the caller computed one', () => {
    const base = { order: SAMPLE_OPEN_ORDER, printedAt: '2026-12-01T13:58:00-06:00' };
    const without = billTicket({ ...base, context: SAMPLE_CONTEXT });
    const withTips = billTicket({
      ...base,
      context: SAMPLE_CONTEXT,
      tipSuggestions: [{ percent: '10' as never, amount: 7390 as Centavos }],
    });
    const text = (ticket: Ticket) =>
      ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
    expect(text(without)).not.toContain(paper.bill.tipSuggested);
    expect(text(withTips)).toContain(paper.bill.tipSuggested);
    expect(text(withTips)).toMatch(/10% +\$73\.90/);
  });
});

describe('kitchenTicket', () => {
  const lines = SAMPLE_OPEN_ORDER.lines ?? [];
  const text = (ticket: Ticket) =>
    ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

  it('marks an addition by itself when the station already has lines of the order', () => {
    const unsent = lines.filter((line) => line.station_id === SAMPLE_KITCHEN.id && !line.sent_at);
    const ticket = kitchenTicket({
      order: SAMPLE_OPEN_ORDER,
      station: SAMPLE_KITCHEN,
      lines: unsent,
      sentAt: '2026-12-01T13:50:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(ticket)).toContain(paper.kitchen.addition);
  });

  it('does not mark the first ticket of an order', () => {
    const fresh: Order = {
      ...SAMPLE_OPEN_ORDER,
      lines: lines.map((line) => ({ ...line, sent_at: null })),
    };
    const ticket = kitchenTicket({
      order: fresh,
      station: SAMPLE_KITCHEN,
      lines: fresh.lines ?? [],
      sentAt: '2026-12-01T13:40:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(ticket)).not.toContain(paper.kitchen.addition);
  });

  it('prints a cancellation with the reason and no line to prepare', () => {
    const out = text(SAMPLE_TICKETS.kitchenVoid());
    expect(out).toContain(paper.kitchen.voidTitle);
    expect(out).toContain('Taco de asada');
    expect(out).toContain('Motivo: Se capturó mal');
  });

  it('prints the note in capitals and every modifier, free or not', () => {
    const out = text(SAMPLE_TICKETS.kitchen());
    expect(out).toContain('** BIEN DORADOS **');
    expect(out).toContain('+ Sin cebolla');
    expect(out).toContain('+ Queso extra');
  });

  it('prints the short name the dish was sold with, and the name when it has none', () => {
    const [first] = lines;
    if (!first) throw new Error('no sample line');
    const print = (line: typeof first) =>
      text(
        kitchenTicket({
          order: SAMPLE_OPEN_ORDER,
          station: SAMPLE_KITCHEN,
          lines: [line],
          sentAt: '2026-12-01T13:40:00-06:00',
          context: SAMPLE_CONTEXT,
        }),
      );
    expect(print({ ...first, short_name: 'PASTOR' })).toContain('3 x PASTOR');
    expect(print({ ...first, short_name: null })).toContain(`3 x ${first.name}`);
    expect(print({ ...first, short_name: '  ' })).toContain(`3 x ${first.name}`);
  });

  it('rings the kitchen beeper and prints the time in the restaurant, not in UTC', () => {
    const ticket = SAMPLE_TICKETS.kitchen();
    expect(ticket.beep).toBe(true);
    expect(text(ticket)).toContain('13:40');
  });
});

describe('billTicket and receiptTicket', () => {
  const text = (ticket: Ticket) =>
    ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

  it('leaves voided lines off the bill', () => {
    expect(text(SAMPLE_TICKETS.bill())).not.toContain('Taco de asada');
  });

  it('prints the fiscal header of the location', () => {
    const out = text(SAMPLE_TICKETS.bill());
    expect(out).toContain('Taquería El Güero S.A. de C.V.');
    expect(out).toContain('RFC TEG200101AAA');
    expect(out).toContain(paper.bill.fiscal.none);
  });

  it('prints payments, tips and change on a receipt and none on a bill', () => {
    const receipt = text(SAMPLE_TICKETS.receipt());
    expect(receipt).toMatch(/Tarjeta 4821 +\$400\.00/);
    expect(receipt).toMatch(/Recibido +\$400\.00/);
    expect(receipt).toMatch(/Cambio +\$21\.00/);
    expect(receipt).toMatch(/Propinas +\$100\.00/);
    expect(text(SAMPLE_TICKETS.bill())).not.toContain('Tarjeta');
  });

  it('opens the drawer only when asked', () => {
    expect(SAMPLE_TICKETS.receipt().openDrawer).toBe(true);
    expect(SAMPLE_TICKETS.receiptSplit().openDrawer).toBeUndefined();
  });

  it('prints one check of a split with its own total and payments', () => {
    const out = text(SAMPLE_TICKETS.receiptCheck());
    expect(out).toContain('Cuenta 2 de 3');
    expect(out).toMatch(/TOTAL +\$333\.33/);
    expect(out).toMatch(/Total de la mesa +\$1,000\.00/);
    expect(out).not.toContain('Transferencia');
  });

  it('says so when a check was invoiced', () => {
    const [first, ...rest] = SAMPLE_PAID_ORDER.checks;
    if (!first) throw new Error('no check');
    const invoiced: Order = {
      ...SAMPLE_PAID_ORDER,
      checks: [{ ...first, fiscal_status: 'stamped' }, ...rest],
    };
    const ticket = receiptTicket({
      order: invoiced,
      printedAt: '2026-12-01T14:06:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(ticket)).toContain(paper.bill.fiscal.stamped);
  });

  it('refuses a check the order does not have', () => {
    expect(() =>
      billTicket({
        order: SAMPLE_OPEN_ORDER,
        checkId: 'nope',
        printedAt: '2026-12-01T14:06:00-06:00',
        context: SAMPLE_CONTEXT,
      }),
    ).toThrow(/no check/);
  });
});

describe('shiftReportTicket', () => {
  it('names the difference and marks a shift that is still open', () => {
    const text = (ticket: Ticket) =>
      ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
    expect(text(SAMPLE_TICKETS.shiftReport())).toMatch(/Faltante +-\$15\.00/);
    const open = shiftReportTicket({
      report: {
        ...SAMPLE_SHIFT_REPORT,
        shift: { ...SAMPLE_SHIFT_REPORT.shift, close: null, status: 'open' },
        counted_cash: null,
        difference: null,
      },
      printedAt: '2026-12-01T15:00:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(open)).toContain(paper.shift.partial);
    expect(text(open)).not.toContain(paper.shift.counted);
  });

  it('names the place and the people from the report itself', () => {
    const text = (ticket: Ticket) =>
      ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
    const [first, ...others] = SAMPLE_SHIFT_REPORT.cash_movements;
    if (!first) throw new Error('no sample movement');
    const manager = '00000000-0000-7000-8000-000000000999';
    const out = text(
      shiftReportTicket({
        report: {
          ...SAMPLE_SHIFT_REPORT,
          location_name: 'Sucursal Norte',
          staff_names: { [first.created_by]: 'Beto', [manager]: 'Marisol' },
          cash_movements: [{ ...first, authorized_by: manager }, ...others],
        },
        printedAt: '2026-12-01T17:12:00-06:00',
        // a context that knows nobody and another location: the report is what is printed
        context: {
          ...SAMPLE_CONTEXT,
          staff: {},
          location: { ...SAMPLE_CONTEXT.location, name: 'X' },
        },
      }),
    );
    expect(out).toContain('Sucursal Norte');
    expect(out).toContain(paper.shift.by('Beto'));
    expect(out).toContain(paper.shift.authorizedBy('Marisol'));
  });
});

describe('what contract v0.3 lets a bill print', () => {
  const text = (ticket: Ticket) =>
    ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
  const bill = (context = SAMPLE_CONTEXT, order = SAMPLE_OPEN_ORDER) =>
    text(billTicket({ order, printedAt: '2026-12-01T13:58:00-06:00', context }));

  it('prints the trade name of the receipt header first, and the tax regime under the RFC', () => {
    const receipt = { ...SAMPLE_CONTEXT.location.receipt, trade_name: 'El Güero Centro' };
    const out = bill({ ...SAMPLE_CONTEXT, location: { ...SAMPLE_CONTEXT.location, receipt } });
    const lines = out.split('\n').map((line) => line.trim());
    expect(lines[0]).toBe('El Güero Centro');
    expect(lines.indexOf('Régimen fiscal: 601 General de Ley Personas')).toBe(
      lines.indexOf('RFC TEG200101AAA') + 1,
    );
  });

  it('falls back to the name of the business when the header has no trade name', () => {
    const receipt = { ...SAMPLE_CONTEXT.location.receipt, trade_name: null, tax_regime: null };
    const out = bill({ ...SAMPLE_CONTEXT, location: { ...SAMPLE_CONTEXT.location, receipt } });
    expect(out.split('\n')[0]?.trim()).toBe(SAMPLE_CONTEXT.businessName);
    expect(out).not.toContain('Régimen fiscal');
  });

  it('prints the amount before discounts only when there is a discount', () => {
    const { totals } = SAMPLE_OPEN_ORDER;
    expect(totals.discount).toBeGreaterThan(0);
    expect(totals.gross).toBe(totals.total + totals.discount);
    const out = bill();
    const amount = formatCentavos(totals.gross).replace('$', '\\$');
    expect(out).toMatch(new RegExp(`${paper.bill.gross} +${amount}`));
    expect(out.indexOf(paper.bill.gross)).toBeLessThan(out.indexOf(paper.bill.discount));
    const plain = (SAMPLE_PAID_ORDER.checks[0]?.totals.discount ?? 1) === 0;
    if (plain) expect(text(SAMPLE_TICKETS.receipt())).not.toContain(paper.bill.gross);
  });
});

describe('a reprint', () => {
  it('starts and ends with the mark, in every template', () => {
    for (const id of SAMPLE_IDS) {
      const lines = ticketToText(
        composeTicket({ ...SAMPLE_TICKETS[id](), copy: true }, { columns: 48, codePage: 'cp850' }),
      );
      expect(lines[0]).toContain(paper.copy);
      expect(lines.at(-1)).toContain(paper.copy);
    }
  });
});
