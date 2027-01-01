import path from 'node:path';
import {
  type Centavos,
  centavos,
  type MovedSale,
  type Order,
  type OrderLine,
  type ShiftReport,
} from '@tamal/api-client';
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
import { chargedOf, computeOrder, totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import {
  billTicket,
  destinationOf,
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
      // #1787: on a receipt, what a tipped payment charged is `@tamal/money`'s (`chargedOf`)
      if (ticket.kind === 'receipt') {
        for (const payment of (document as Order).payments ?? []) {
          if ((payment.tip ?? 0) > 0) onDocument.add(formatCentavos(chargedOf(payment)));
        }
      }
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

  it('a kitchen ticket has no prices but a weighed dish’s price per kilo (TM-2102)', () => {
    for (const id of ['kitchen', 'kitchenAddition', 'kitchenVoid'] as const) {
      const lines = ticketToText(
        composeTicket(SAMPLE_TICKETS[id](), { columns: 48, codePage: 'cp850' }),
      );
      const amounts = lines
        .filter((line) => !/^ {3}\$[\d,]+\.\d\d por kilo$/.test(line))
        .flatMap((line) => line.match(/-?\$[\d,]+\.\d\d/g) ?? []);
      expect(amounts).toEqual([]);
    }
    expect(printedAmounts(SAMPLE_TICKETS.kitchen())).toEqual(['$320.00']);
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

  it('a copy of a ticket that may never have come out says to prepare it (#1038)', () => {
    const [first] = lines;
    if (!first) throw new Error('no sample line');
    const base = {
      order: SAMPLE_OPEN_ORDER,
      station: SAMPLE_KITCHEN,
      lines: [first],
      sentAt: '2026-12-01T13:40:00-06:00',
      context: SAMPLE_CONTEXT,
    };
    expect(text(kitchenTicket({ ...base, firstMayBeMissing: true }))).toContain(
      paper.kitchen.firstMayBeMissing,
    );
    expect(text(kitchenTicket(base))).not.toContain(paper.kitchen.firstMayBeMissing);
  });

  it('prints a cancellation with the reason and no line to prepare', () => {
    const out = text(SAMPLE_TICKETS.kitchenVoid());
    expect(out).toContain(paper.kitchen.voidTitle);
    expect(out).toContain('Taco de asada');
    expect(out).toContain('Motivo: Se capturó mal');
  });

  it('a cancellation says who cancelled it and the note they typed', () => {
    const out = text(SAMPLE_TICKETS.kitchenVoid());
    expect(out).toContain('Canceló: Ana');
    expect(out).toContain('Nota: El cliente ya no lo quiere');
  });

  it('prints the note in capitals and every modifier, free or not', () => {
    const out = text(SAMPLE_TICKETS.kitchen());
    expect(out).toContain('** BIEN DORADOS **');
    expect(out).toContain('+ Sin cebolla');
    expect(out).toContain('+ Queso extra');
  });

  it('uses the short kitchen name when the menu has one', () => {
    const [first] = lines;
    if (!first) throw new Error('no sample line');
    const ticket = kitchenTicket({
      order: SAMPLE_OPEN_ORDER,
      station: SAMPLE_KITCHEN,
      lines: [first],
      sentAt: '2026-12-01T13:40:00-06:00',
      context: SAMPLE_CONTEXT,
      shortNames: { [first.menu_item_id]: 'PASTOR' },
    });
    expect(text(ticket)).toContain('3 x PASTOR');
  });

  it('prints a note for some of the units as the waiter chose it: 2 SIN CEBOLLA (#1865)', () => {
    const [first] = lines;
    if (!first) throw new Error('no sample line');
    const ticket = kitchenTicket({
      order: SAMPLE_OPEN_ORDER,
      station: SAMPLE_KITCHEN,
      lines: [{ ...first, note: '2 sin cebolla' }],
      sentAt: '2026-12-01T13:40:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(ticket)).toContain('** 2 SIN CEBOLLA **');
  });

  it('rings the kitchen beeper and prints the time in the restaurant, not in UTC', () => {
    const ticket = SAMPLE_TICKETS.kitchen();
    expect(ticket.beep).toBe(true);
    expect(text(ticket)).toContain('13:40');
  });
});

describe('the name of an order with no table (#1246)', () => {
  const text = (ticket: Ticket) =>
    ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
  const takeout: Order = {
    ...SAMPLE_OPEN_ORDER,
    channel: 'takeout',
    table_id: null,
    table_label: null,
    name: 'Ana',
  };

  it('is said after the channel, and a table-less order without one reads as before', () => {
    expect(destinationOf(takeout)).toBe('Para llevar · Ana');
    expect(destinationOf({ ...takeout, name: null })).toBe('Para llevar');
    expect(destinationOf({ channel: 'takeout', table_label: null })).toBe('Para llevar');
  });

  it('is on the kitchen ticket and on the bill', () => {
    const unsent = (takeout.lines ?? []).filter((line) => !line.sent_at);
    const kitchen = kitchenTicket({
      order: takeout,
      station: SAMPLE_KITCHEN,
      lines: unsent.length > 0 ? unsent : (takeout.lines ?? []),
      sentAt: '2026-12-01T13:50:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    // the kitchen prints its destination in big letters, spaced out
    expect(text(kitchen).replaceAll(' ', '')).toContain('Parallevar·Ana');
    const bill = billTicket({
      order: takeout,
      printedAt: '2026-12-01T14:10:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(bill)).toContain('Para llevar · Ana');
  });
});

describe('billTicket and receiptTicket', () => {
  const text = (ticket: Ticket) =>
    ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

  it('leaves voided lines off the bill', () => {
    expect(text(SAMPLE_TICKETS.bill())).not.toContain('Taco de asada');
  });

  it('leaves off a line that a later one replaced', () => {
    const lines = (SAMPLE_OPEN_ORDER.lines ?? []).map((each) =>
      each.name === 'Gringa' ? { ...each, superseded_by: 'replacement-line' } : each,
    );
    const ticket = billTicket({
      order: { ...SAMPLE_OPEN_ORDER, lines },
      printedAt: '2026-12-01T14:10:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(ticket)).not.toContain('Gringa');
    expect(text(SAMPLE_TICKETS.bill())).toContain('Gringa');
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

  it('prints a check of a split by seat with its own dishes and its part of the shared ones (#1289)', () => {
    const [one, two, shared] = (SAMPLE_OPEN_ORDER.lines ?? []).filter((x) => x.void == null);
    if (!one || !two || !shared) throw new Error('no lines');
    const checkTwo = '00000000-0000-0000-0000-000000001002';
    const seatOf = (x: OrderLine, seat: number | null, checkId: string): OrderLine => ({
      ...x,
      seat,
      check_id: checkId,
    });
    const order = computeOrder({
      ...SAMPLE_OPEN_ORDER,
      split_mode: 'by_seat',
      checks: [
        ...SAMPLE_OPEN_ORDER.checks,
        { ...SAMPLE_OPEN_ORDER.checks[0], id: checkTwo, seq: 2 } as Order['checks'][number],
      ],
      lines: [
        seatOf(one, 1, SAMPLE_OPEN_ORDER.checks[0]?.id ?? ''),
        seatOf(two, 2, checkTwo),
        seatOf(shared, null, SAMPLE_OPEN_ORDER.checks[0]?.id ?? ''),
      ],
    });
    const second = order.checks[1];
    if (!second) throw new Error('no second check');
    const out = text(
      billTicket({
        order,
        checkId: second.id,
        printedAt: '2026-12-01T14:06:00-06:00',
        context: SAMPLE_CONTEXT,
      }),
    );
    expect(out).toContain(two.name);
    expect(out).not.toContain(one.name);
    // #1429: the shared dish is named, and the check is titled with its seat.
    expect(out).toContain(shared.name);
    expect(out).toContain('compartido entre 2');
    expect(out).toContain(paper.bill.seat(2));
    expect(out).not.toContain(paper.bill.checkOf(2, 2));
    expect(out).toMatch(
      new RegExp(
        `TOTAL +\\$${(second.totals.total / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
      ),
    );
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

describe('shiftReportTicket courtesies (#169, #847)', () => {
  const lines = (ticket: Ticket) =>
    ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

  it('lists each courtesy with the dish, the reason in words, who gave it and who allowed it', () => {
    const printed = lines(SAMPLE_TICKETS.shiftReport());
    expect(printed).toMatch(/Cortesías +\$45\.00/);
    expect(printed).toMatch(/A-0003 1 Tacos al pastor +\$45\.00/); // #1751: with its units
    expect(printed).toMatch(/Motivo: Cumpleaños/);
    expect(printed).toMatch(/Dio Beto/);
    expect(printed).toMatch(/Autorizó Ana/);
  });

  it('says so on paper when a courtesy has a person the report cannot name', () => {
    const report = { ...SAMPLE_SHIFT_REPORT, staff_names: {} };
    const printed = lines(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
    );
    expect(printed).toMatch(/Dio \?/);
    expect(printed).toMatch(/Autorizó \?/);
  });

  it('says how many courtesies the report left out', () => {
    const report = { ...SAMPLE_SHIFT_REPORT, courtesy_items_omitted: 3 };
    const printed = lines(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
    );
    expect(printed).toMatch(/Y 3 más sin listar/);
  });

  it('lists the cash waiters handed in, naming each one (#1250)', () => {
    const waiter = '00000000-0000-0000-0000-00000000000b';
    const report: ShiftReport = {
      ...SAMPLE_SHIFT_REPORT,
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [waiter]: 'Mari' },
      hand_ins: [
        {
          staff_id: waiter,
          count: 2,
          amount: centavos(42000),
          tips: centavos(2000),
          received: centavos(30000),
        },
      ],
      hand_ins_omitted: 1,
    };
    const printed = lines(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
    );
    expect(printed).toMatch(/EFECTIVO DE MESEROS/);
    expect(printed).toMatch(/Mari \(2\) +\$420\.00/);
    expect(printed).toMatch(/Recibido +\$300\.00/);
    // 420.00 + 20.00 tips - 300.00 received: still to hand over, never a shortage
    expect(printed).toMatch(/Por entregar: Mari +\$140\.00/);
    expect(printed).toMatch(/Y 1 más sin listar/);
  });

  it('prints no "Por entregar" line once everything was received', () => {
    const waiter = '00000000-0000-0000-0000-00000000000b';
    const report: ShiftReport = {
      ...SAMPLE_SHIFT_REPORT,
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [waiter]: 'Mari' },
      hand_ins: [
        {
          staff_id: waiter,
          count: 1,
          amount: centavos(13000),
          tips: centavos(0),
          received: centavos(13000),
        },
      ],
    };
    const printed = lines(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
    );
    expect(printed).not.toMatch(/Por entregar/);
  });

  it('prints what the report says she still owes (#1475): a refund can change it', () => {
    const waiter = '00000000-0000-0000-0000-00000000000b';
    const report: ShiftReport = {
      ...SAMPLE_SHIFT_REPORT,
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [waiter]: 'Mari' },
      // received 100.00 for a sale refunded since; 50.00 taken after it is still hers
      hand_ins: [
        {
          staff_id: waiter,
          count: 1,
          amount: centavos(5000),
          tips: centavos(0),
          received: centavos(10000),
          pending: centavos(5000),
        },
      ],
    };
    const printed = lines(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
    );
    expect(printed).toMatch(/Por entregar: Mari +\$50\.00/);
  });

  it('prints what a later shift received of what the close left (#1487)', () => {
    const waiter = '00000000-0000-0000-0000-00000000000b';
    const report: ShiftReport = {
      ...SAMPLE_SHIFT_REPORT,
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [waiter]: 'Mari' },
      hand_ins: [
        {
          staff_id: waiter,
          count: 1,
          amount: centavos(13000),
          tips: centavos(0),
          received: centavos(0),
          pending: centavos(3000),
          received_after_close: centavos(10000),
        },
      ],
    };
    const printed = lines(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
    );
    expect(printed).toMatch(/Recibido en otro turno +\$100\.00/);
    expect(printed).toMatch(/Por entregar: Mari +\$30\.00/);
  });

  it('prints what another open shift’s drawer received of her cash (#1522)', () => {
    const waiter = '00000000-0000-0000-0000-00000000000b';
    const report: ShiftReport = {
      ...SAMPLE_SHIFT_REPORT,
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [waiter]: 'Mari' },
      hand_ins: [
        {
          staff_id: waiter,
          count: 1,
          amount: centavos(13000),
          tips: centavos(0),
          received: centavos(0),
          pending: centavos(3000),
          received_elsewhere: centavos(10000),
        },
      ],
    };
    const printed = lines(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
    );
    expect(printed).toMatch(/Recibido en otra caja +\$100\.00/);
    expect(printed).toMatch(/Por entregar: Mari +\$30\.00/);
  });

  it('prints what a manager wrote off as written off, not owed (#1502)', () => {
    const waiter = '00000000-0000-0000-0000-00000000000b';
    const report: ShiftReport = {
      ...SAMPLE_SHIFT_REPORT,
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [waiter]: 'Mari' },
      hand_ins: [
        {
          staff_id: waiter,
          count: 1,
          amount: centavos(13000),
          tips: centavos(0),
          received: centavos(0),
          pending: centavos(0),
          received_after_close: centavos(3000),
          written_off: centavos(10000),
        },
      ],
      cash_movements: [
        {
          id: '00000000-0000-0000-0000-0000000000f1',
          shift_id: SAMPLE_SHIFT_REPORT.shift.id,
          kind: 'write_off',
          amount: centavos(10000),
          reason_code: 'write_off_left',
          from_staff_id: waiter,
          from_shift_id: '00000000-0000-0000-0000-0000000000f2',
          created_at: '2026-12-01T22:00:00Z',
          created_by: SAMPLE_SHIFT_REPORT.shift.opened_by,
          device_id: SAMPLE_SHIFT_REPORT.shift.device_id,
          flags: [],
        },
      ],
    };
    const printed = lines(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
    );
    expect(printed).toMatch(/Dado por perdido +\$100\.00/);
    // the movement line, its reason cut to the paper's width
    expect(printed).toMatch(/Dado por perdido Ya no trabaja +\$100\.00/);
    expect(printed).not.toMatch(/Por entregar: Mari/);
  });

  it('prints no hand-in section when nobody handed cash in', () => {
    const printed = lines(
      shiftReportTicket({
        report: SAMPLE_SHIFT_REPORT,
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
    );
    expect(printed).not.toMatch(/EFECTIVO DE MESEROS/);
  });

  it('prints a report with no list (an older server) as before', () => {
    const older = { ...SAMPLE_SHIFT_REPORT };
    delete older.courtesy_items;
    delete older.courtesy_items_omitted;
    const printed = lines(
      shiftReportTicket({
        report: older,
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
    );
    expect(printed).toMatch(/Cortesías +\$45\.00/);
    expect(printed).not.toMatch(/Motivo:/);
  });
});

describe('shiftReportTicket', () => {
  it('names the difference and marks a shift that is still open', () => {
    const text = (ticket: Ticket) =>
      ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
    expect(text(SAMPLE_TICKETS.shiftReport())).toMatch(/Faltante +-\$15\.00/);
    // The float that stands is the report's (a manager may have resolved another one).
    const resolved = shiftReportTicket({
      report: { ...SAMPLE_SHIFT_REPORT, opening_float: centavos(100000) },
      printedAt: '2026-12-01T17:20:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(resolved)).toMatch(/Fondo inicial +\$1,000\.00/);
    // The count under "counted cash" is the one that amount stands on: a recount's, and
    // no list at all when a manager's resolution set the amount.
    const recount = {
      at: '2026-12-01T18:00:00-06:00',
      by: SAMPLE_SHIFT_REPORT.shift.opened_by,
      expected_cash: centavos(70000),
      difference: centavos(0),
      counted_cash: centavos(70000),
      note: 'Recuento.',
      counted: [{ denomination: centavos(10000), count: 7 }],
    };
    const recounted = shiftReportTicket({
      report: {
        ...SAMPLE_SHIFT_REPORT,
        counted_cash: centavos(70000),
        shift: {
          ...SAMPLE_SHIFT_REPORT.shift,
          recount: { close: recount, device_id: null, received_at: '2026-12-01T18:00:00-06:00' },
        },
      },
      printedAt: '2026-12-01T18:05:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(recounted)).toContain('7 x $100.00');
    expect(text(recounted)).not.toContain('10 x $500.00');
    expect(text(recounted)).toContain('Recuento.');
    const set = shiftReportTicket({
      report: { ...SAMPLE_SHIFT_REPORT, counted_cash: centavos(123400) },
      printedAt: '2026-12-01T18:05:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(set)).not.toContain('10 x $500.00');
    expect(text(set)).not.toContain(paper.shift.count);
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

  it('marks the corte of a shift held for review, so it does not read as final (#841)', () => {
    const text = (ticket: Ticket) =>
      ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
    const held = shiftReportTicket({
      report: {
        ...SAMPLE_SHIFT_REPORT,
        shift: { ...SAMPLE_SHIFT_REPORT.shift, flags: ['sync_conflict'] },
      },
      printedAt: '2026-12-01T17:20:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(held)).toContain(paper.shift.inReview);
    // a close that names a float the shift never had waits for a person too
    const mismatch = shiftReportTicket({
      report: {
        ...SAMPLE_SHIFT_REPORT,
        shift: { ...SAMPLE_SHIFT_REPORT.shift, flags: ['totals_mismatch'] },
      },
      printedAt: '2026-12-01T17:20:00-06:00',
      context: SAMPLE_CONTEXT,
    });
    expect(text(mismatch)).toContain(paper.shift.inReview);
    expect(paper.shift.inReview).toBe('EN REVISIÓN: CORTE NO DEFINITIVO');
    expect(text(SAMPLE_TICKETS.shiftReport())).not.toContain(paper.shift.inReview);
  });
});

describe('what the contract says a ticket prints (#673)', () => {
  const at = (time: string): string => `2026-12-01T${time}:00-06:00`;
  const text = (ticket: Ticket) =>
    ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
  const firstLine = (ticket: Ticket) =>
    (
      ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).find(
        (line) => line.trim() !== '',
      ) ?? ''
    ).trim();
  const report = (extra: Partial<ShiftReport>): ShiftReport => ({
    ...SAMPLE_SHIFT_REPORT,
    ...extra,
  });
  const print = (input: Partial<ShiftReport>, context = SAMPLE_CONTEXT) =>
    text(shiftReportTicket({ report: report(input), printedAt: at('17:20'), context }));

  describe('the first line of a bill and a receipt', () => {
    const withReceipt = (receipt: NonNullable<typeof SAMPLE_CONTEXT.location.receipt>) => ({
      ...SAMPLE_CONTEXT,
      location: { ...SAMPLE_CONTEXT.location, receipt },
    });

    it('is the trade name, not the name of the business', () => {
      const context = withReceipt({ trade_name: 'Los Güeros del Centro' });
      for (const make of [billTicket, receiptTicket]) {
        const order = make === billTicket ? SAMPLE_OPEN_ORDER : SAMPLE_PAID_ORDER;
        expect(firstLine(make({ order, printedAt: at('14:10'), context }))).toBe(
          'Los Güeros del Centro',
        );
      }
    });

    it('is the name of the location when there is no trade name', () => {
      for (const receipt of [{ rfc: 'TEG200101AAA' }, { trade_name: '  ' }]) {
        const ticket = billTicket({
          order: SAMPLE_OPEN_ORDER,
          printedAt: at('14:10'),
          context: withReceipt(receipt),
        });
        expect(firstLine(ticket)).toBe('Centro');
      }
      const none = billTicket({
        order: SAMPLE_OPEN_ORDER,
        printedAt: at('14:10'),
        context: {
          ...SAMPLE_CONTEXT,
          location: { name: 'Centro', timezone: 'America/Mexico_City' },
        },
      });
      expect(firstLine(none)).toBe('Centro');
    });
  });

  describe('the dish on a kitchen ticket', () => {
    const [first] = SAMPLE_OPEN_ORDER.lines ?? [];
    if (!first) throw new Error('no sample line');
    const cook = (line: OrderLine, shortNames?: Record<string, string>) =>
      text(
        kitchenTicket({
          order: SAMPLE_OPEN_ORDER,
          station: SAMPLE_KITCHEN,
          lines: [line],
          sentAt: at('13:40'),
          context: SAMPLE_CONTEXT,
          ...(shortNames === undefined ? {} : { shortNames }),
        }),
      );

    it("is the line's short name when it has one", () => {
      const out = cook({ ...first, short_name: 'PASTOR' });
      expect(out).toContain('3 x PASTOR');
      expect(out).not.toContain(first.name);
    });

    it('is the name when the short name is empty', () => {
      expect(cook({ ...first, short_name: '  ' })).toContain(`3 x ${first.name}`);
      expect(cook({ ...first, short_name: null })).toContain(`3 x ${first.name}`);
    });

    it("lets the line's own short name win over the menu's map", () => {
      expect(cook({ ...first, short_name: 'PASTOR' }, { [first.menu_item_id]: 'OTRO' })).toContain(
        '3 x PASTOR',
      );
    });
  });

  describe('the shift report', () => {
    it('prints what ties net sales to the money by method', () => {
      const out = print({
        paid_not_in_sales: centavos(12000),
        sales_paid_elsewhere: centavos(8050),
      });
      expect(out).toMatch(/Cobros de ventas de otros cortes +\$120\.00/);
      // #1822: in "CUADRE DE COBROS", where it is taken off the sales
      expect(out).toMatch(/Ventas cobradas en otro turno +-\$80\.50/);
    });

    it('prints neither line when the report has none or they are zero', () => {
      for (const extra of [
        {},
        { paid_not_in_sales: centavos(0), sales_paid_elsewhere: centavos(0) },
      ]) {
        const out = print(extra);
        expect(out).not.toContain('Cobros de ventas de otros cortes');
        expect(out).not.toContain('Ventas cobradas en otro turno');
      }
    });

    it('lists what changed after the close, whose money a late payment is in, and the rows left out', () => {
      const out = print({
        after_close: [
          {
            kind: 'paid',
            at: at('17:30'),
            folio: 'B-0050',
            order_id: 'o1',
            amount: centavos(25000),
            drawer_shift_id: SAMPLE_SHIFT_REPORT.shift.id,
          },
          {
            kind: 'paid',
            at: at('17:35'),
            folio: 'B-0051',
            order_id: 'o2',
            amount: centavos(10000),
            drawer_shift_id: 'another-shift',
          },
          {
            kind: 'paid',
            at: at('17:36'),
            folio: 'B-0052',
            order_id: 'o3',
            amount: centavos(5000),
            drawer_shift_id: null,
          },
          {
            kind: 'refunded',
            at: at('17:40'),
            folio: 'B-0042',
            order_id: 'o4',
            amount: centavos(7000),
          },
          { kind: 'reopened', at: at('17:45'), folio: 'B-0043', order_id: 'o5' },
        ],
        after_close_omitted: 3,
      });
      expect(out).toContain('DESPUÉS DEL CIERRE');
      expect(out).toMatch(/17:30 Pago B-0050 +\$250\.00/);
      expect(out).toMatch(/17:40 Devolución B-0042 +\$70\.00/);
      expect(out).toMatch(/17:45 Reabierta B-0043/);
      expect(out).toContain('Entró a esta caja');
      expect(out).toContain('Entró a otra caja');
      expect(out).toContain('No entró a ninguna caja');
      expect(out).toContain('Y 3 más sin listar');
    });

    it('lists the payments that name no shift of the location', () => {
      const out = print({
        stray_payments: [
          {
            payment_id: 'p1',
            order_id: 'o1',
            folio: 'B-0060',
            method: 'cash',
            amount: centavos(30000),
            tip: centavos(2000),
            shift_id: 'elsewhere',
          },
        ],
        stray_payments_omitted: 2,
      });
      expect(out).toContain('PAGOS SIN TURNO DE ESTA SUCURSAL');
      expect(out).toMatch(/B-0060 Efectivo +\$300\.00/);
      expect(out).toMatch(/Propina +\$20\.00/);
      expect(out).toContain('Y 2 más sin listar');
    });

    it('prints neither section when the report has no such rows', () => {
      const out = print({});
      expect(out).not.toContain('DESPUÉS DEL CIERRE');
      expect(out).not.toContain('PAGOS SIN TURNO');
      expect(out).not.toContain('COBROS A TURNOS CERRADOS');
      expect(out).not.toContain('VENTAS MOVIDAS');
    });

    it("heads the report with the report's own location name, not the device's", () => {
      const out = print(
        { location_name: 'Sucursal Norte' },
        { ...SAMPLE_CONTEXT, location: { ...SAMPLE_CONTEXT.location, name: 'Otro nombre' } },
      );
      expect(out).toContain('Sucursal Norte');
      expect(out).not.toContain('Otro nombre');
    });

    it("prints who authorized a cash movement, from the report's staff_names", () => {
      const [first, ...rest] = SAMPLE_SHIFT_REPORT.cash_movements;
      if (first === undefined) throw new Error('sample has movements');
      const out = print({
        cash_movements: [{ ...first, authorized_by: SAMPLE_SHIFT_REPORT.shift.opened_by }, ...rest],
      });
      expect(out).toContain('Autorizó Beto');
      // (the sample's courtesy was allowed by a manager too: leave it out of this check)
      expect(print({ courtesy_items: [] })).not.toContain('Autorizó');
      // A person the server does not know prints no line, like the person who recorded.
      const unknown = print({
        courtesy_items: [],
        cash_movements: [{ ...first, authorized_by: 'nobody' }, ...rest],
      });
      expect(unknown).not.toContain('Autorizó');
    });

    it('lists the payments taken into this drawer that name an earlier shift, and the rows left out', () => {
      const out = print({
        paid_into_closed: [
          {
            kind: 'paid',
            at: at('09:30'),
            folio: 'B-0070',
            order_id: 'o1',
            amount: centavos(20000),
            shift_id: 'earlier-shift',
          },
        ],
        paid_into_closed_omitted: 4,
      });
      expect(out).toContain('COBROS A TURNOS CERRADOS');
      expect(out).toMatch(/09:30 Pago B-0070 +\$200\.00/);
      expect(out).toContain('Y 4 más sin listar');
    });

    describe('the sales that moved after the count', () => {
      const SHIFT_ID = SAMPLE_SHIFT_REPORT.shift.id;
      // A long sentence wraps on the paper: compare it as one line.
      const moved = (row: Partial<MovedSale>) =>
        print({
          moved_sales: [
            {
              amount: centavos(5000),
              folio: 'B-0080',
              order_id: 'o1',
              from_shift_id: SHIFT_ID,
              to_shift_id: 'other-shift',
              other_cashier_id: SAMPLE_SHIFT_REPORT.shift.opened_by,
              ...row,
            },
          ],
          moved_sales_omitted: 2,
        }).replace(/\s+/g, ' ');

      it('says where a sale that left went, by name', () => {
        const out = moved({});
        expect(out).toContain('VENTAS MOVIDAS DESPUÉS DEL CIERRE');
        expect(out).toContain('B-0080 Venta de $50.00 movida al turno de Beto');
        expect(out).toContain('Y 2 más sin listar');
      });

      it('says a sale that left and counts in no shift now', () => {
        expect(moved({ to_shift_id: null, other_cashier_id: null })).toContain(
          'B-0080 Venta de $50.00 movida: ya no cuenta en ningún turno',
        );
      });

      it('says where a sale that came in came from', () => {
        expect(moved({ from_shift_id: 'other-shift', to_shift_id: SHIFT_ID })).toContain(
          'B-0080 Venta de $50.00 movida desde el turno de Beto',
        );
        expect(
          moved({ from_shift_id: null, to_shift_id: SHIFT_ID, other_cashier_id: null }),
        ).toContain('B-0080 Venta de $50.00 movida a este turno');
      });

      it('names no one when the server does not know the other cashier', () => {
        expect(moved({ other_cashier_id: 'nobody' })).toContain(
          'B-0080 Venta de $50.00 movida a otro turno',
        );
        expect(
          moved({
            from_shift_id: 'other-shift',
            to_shift_id: SHIFT_ID,
            other_cashier_id: 'nobody',
          }),
        ).toContain('B-0080 Venta de $50.00 movida desde otro turno');
      });
    });

    it("names people from the report's own staff_names, not from the device's list", () => {
      const out = print({}, { ...SAMPLE_CONTEXT, staff: {} });
      expect(out).toContain('Registró Beto');
      const renamed = print(
        {},
        { ...SAMPLE_CONTEXT, staff: { [SAMPLE_SHIFT_REPORT.shift.opened_by]: 'Otro' } },
      );
      expect(renamed).toContain('Registró Beto');
      expect(renamed).not.toContain('Registró Otro');
    });

    describe('the count under "counted cash"', () => {
      const counted = SAMPLE_SHIFT_REPORT.shift.close?.counted_cash ?? centavos(0);
      const recountClose = {
        at: at('18:00'),
        by: SAMPLE_SHIFT_REPORT.shift.opened_by,
        expected_cash: centavos(670000),
        difference: centavos(-1500),
        counted_cash: counted,
        note: 'Nota del recuento.',
        counted: [{ denomination: centavos(10000), count: 6 }],
      };
      const recount = { close: recountClose, device_id: null, received_at: at('18:00') };
      const shiftWith = (extra: Partial<ShiftReport['shift']>) => ({
        ...SAMPLE_SHIFT_REPORT.shift,
        ...extra,
      });
      const resolution = {
        at: at('19:00'),
        by: 'manager',
        counted_cash: counted,
        opening_float: centavos(150000),
      };

      it("prints the close's note and list while the shift is held, though a recount has the same amount", () => {
        const out = print({ shift: shiftWith({ flags: ['sync_conflict'], recount }) });
        expect(out).toContain('Faltó un billete de cambio.');
        expect(out).toContain('10 x $500.00');
        expect(out).not.toContain('Nota del recuento.');
        expect(out).not.toContain('6 x $100.00');
      });

      it("prints the close's when a manager resolved to the kept close's amount", () => {
        const out = print({ shift: shiftWith({ flags: ['sync_conflict'], resolution, recount }) });
        expect(out).toContain('Faltó un billete de cambio.');
        expect(out).not.toContain('Nota del recuento.');
      });

      it("prints the recount's when no one holds or resolves the shift and it has the amount", () => {
        const out = print({ shift: shiftWith({ recount }) });
        expect(out).toContain('Nota del recuento.');
        expect(out).toContain('6 x $100.00');
        expect(out).not.toContain('Faltó un billete de cambio.');
      });

      it("prints the recount's when the resolution was made while the shift was open (no count)", () => {
        const out = print({
          shift: shiftWith({ resolution: { ...resolution, counted_cash: null }, recount }),
        });
        expect(out).toContain('Nota del recuento.');
        expect(out).not.toContain('Faltó un billete de cambio.');
      });

      it("prints the recount's when a manager resolved to the recount's amount", () => {
        const out = print({
          counted_cash: centavos(70000),
          shift: shiftWith({
            resolution: { ...resolution, counted_cash: centavos(70000) },
            recount: {
              ...recount,
              close: { ...recountClose, counted_cash: centavos(70000) },
            },
          }),
        });
        expect(out).toContain('Nota del recuento.');
        expect(out).not.toContain('Faltó un billete de cambio.');
      });

      it("prints another tablet's close when a manager resolved to its amount", () => {
        const other = {
          ...recountClose,
          counted_cash: centavos(655500),
          note: 'Cierre de la otra tablet.',
        };
        const out = print({
          counted_cash: centavos(655500),
          shift: shiftWith({
            resolution: { ...resolution, counted_cash: centavos(655500) },
            received: [{ close: other, device_id: 'other-device', received_at: at('17:11') }],
          }),
        });
        expect(out).toContain('Cierre de la otra tablet.');
        expect(out).not.toContain('Faltó un billete de cambio.');
      });

      it('prints no list when the resolution set an amount no close has', () => {
        const out = print({
          counted_cash: centavos(123400),
          shift: shiftWith({
            resolution: { ...resolution, counted_cash: centavos(123400) },
            recount,
          }),
        });
        expect(out).not.toContain('Nota del recuento.');
        expect(out).not.toContain('Faltó un billete de cambio.');
        expect(out).not.toContain('CONTEO');
      });
    });
  });
});

describe('a line sold by weight (#749)', () => {
  const text = (ticket: Ticket) =>
    ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
  const first = (SAMPLE_OPEN_ORDER.lines ?? []).find((line) => line.void == null);
  if (first === undefined) throw new Error('the sample order has no line');
  // The server writes "2.000" back as "2": only the dish says it is kilos.
  const kilo = (qty: string): Order => ({
    ...SAMPLE_OPEN_ORDER,
    lines: [
      { ...first, name: 'Carnitas', qty: qty as OrderLine['qty'], sent_at: null, short_name: null },
    ],
  });
  const weighed = { ...SAMPLE_CONTEXT, weightItems: new Set([first.menu_item_id]) };
  const printedAt = '2026-12-01T14:10:00-06:00';
  const kitchen = (order: Order, context: typeof SAMPLE_CONTEXT) =>
    text(
      kitchenTicket({
        order,
        station: SAMPLE_KITCHEN,
        lines: order.lines ?? [],
        sentAt: printedAt,
        context,
      }),
    );

  it('prints the weight on a kitchen ticket, with its decimals', () => {
    expect(kitchen(kilo('0.350'), weighed)).toContain('0.35 kg Carnitas');
  });

  it('prints a whole number of kilos as kilos, not as pieces, when the dish is sold by weight', () => {
    const out = kitchen(kilo('2'), weighed);
    expect(out).toContain('2 kg Carnitas');
    expect(out).not.toContain('2 x Carnitas');
  });

  it('prints a quantity with decimals as a weight even when the dish is not known', () => {
    expect(kitchen(kilo('0.75'), SAMPLE_CONTEXT)).toContain('0.75 kg Carnitas');
  });

  it('still prints a count as a count', () => {
    expect(kitchen(kilo('2'), SAMPLE_CONTEXT)).toContain('2 x Carnitas');
  });

  describe('a line that says it was sold by weight (#760)', () => {
    const snap = (qty: string, sold: boolean | null | undefined): Order => {
      const order = kilo(qty);
      const [only] = order.lines ?? [];
      if (only === undefined) throw new Error('no line');
      const line = sold === undefined ? only : { ...only, sold_by_weight: sold };
      return { ...order, lines: [line] };
    };

    it('prints kilos with no menu at all, whole kilos included', () => {
      expect(kitchen(snap('2', true), SAMPLE_CONTEXT)).toContain('2 kg Carnitas');
      for (const make of [billTicket, receiptTicket]) {
        expect(
          text(make({ order: snap('2', true), printedAt, context: SAMPLE_CONTEXT })),
        ).toContain('2 kg Carnitas');
      }
    });

    it('keeps a count a count even when the menu now lists the dish by weight', () => {
      expect(kitchen(snap('2', false), weighed)).toContain('2 x Carnitas');
    });

    it('asks the menu when the line says nothing (an old line)', () => {
      expect(kitchen(snap('2', null), weighed)).toContain('2 kg Carnitas');
      expect(kitchen(snap('2', undefined), weighed)).toContain('2 kg Carnitas');
      expect(kitchen(snap('2', undefined), SAMPLE_CONTEXT)).toContain('2 x Carnitas');
    });
  });

  it('prints the weight on the bill and on the receipt', () => {
    for (const make of [billTicket, receiptTicket]) {
      const out = text(make({ order: kilo('2'), printedAt, context: weighed }));
      expect(out).toContain('2 kg Carnitas');
      const decimals = text(make({ order: kilo('0.350'), printedAt, context: weighed }));
      expect(decimals).toContain('0.35 kg Carnitas');
    }
  });

  it('prints a count on the bill as before', () => {
    expect(text(billTicket({ order: kilo('2'), printedAt, context: SAMPLE_CONTEXT }))).toContain(
      '2 Carnitas',
    );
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
