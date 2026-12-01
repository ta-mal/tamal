import { describe, expect, it } from 'vitest';
import {
  blank,
  center,
  codePagesOf,
  composeTicket,
  countLines,
  decodeByte,
  encodeText,
  encodeTicket,
  type PrinterProfile,
  resolveProfile,
  row,
  rule,
  text,
  type Ticket,
  ticketToText,
  toPrintable,
} from './index';

const hex = (bytes: Uint8Array | readonly number[]): string =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ');

const ticket = (blocks: Ticket['blocks'], extra: Partial<Ticket> = {}): Ticket => ({
  kind: 'test',
  title: 'Prueba',
  blocks,
  copyLabel: 'REIMPRESIÓN',
  ...extra,
});

const lines = (blocks: Ticket['blocks'], columns = 32): string[] =>
  ticketToText(composeTicket(ticket(blocks), { columns, codePage: 'cp850' }));

const GENERIC = resolveProfile({ model: 'generic', paper: 80 });
const EPSON = resolveProfile({ model: 'epson', paper: 80 });
const STAR = resolveProfile({ model: 'star-line', paper: 80 });

describe('code pages', () => {
  it('prints every Spanish letter in each page a profile can choose', () => {
    const spanish = 'áéíóúüñ¿¡';
    for (const page of ['cp850', 'cp858', 'cp1252', 'cp437'] as const) {
      expect(toPrintable(spanish, page), page).toBe(spanish);
    }
    // Capitals with an accent are what PC437 lacks: the letter stays, the accent goes.
    expect(toPrintable('ÁÉÍÓÚÜÑ', 'cp850')).toBe('ÁÉÍÓÚÜÑ');
    expect(toPrintable('ÁÉÍÓÚÜÑ', 'cp437')).toBe('AÉIOUÜÑ');
  });

  it('encodes PC437 at its own positions', () => {
    // é ñ Ñ ¿ ¡ ü É Ü at their PC437 positions (the same as PC850 for these)
    expect(hex(encodeText('éñÑ¿¡üÉÜ', 'cp437'))).toBe('82 a4 a5 a8 ad 81 90 9a');
  });

  it('falls back to plain ASCII without losing a single column', () => {
    expect(toPrintable('Año nuevo, ¿más piña? ¡Sí!', 'ascii')).toBe('Ano nuevo, ?mas pina? !Si!');
    expect([...encodeText('Piña · ½ kg — 🌮', 'ascii')].every((b) => b < 0x7f)).toBe(true);
    expect(toPrintable('½ 🌮', 'ascii')).toBe('? ?');
  });

  it('reads a byte back as the character it prints', () => {
    for (const page of ['cp850', 'cp858', 'cp1252', 'cp437'] as const) {
      const [byte] = encodeText('ñ', page);
      expect(decodeByte(byte ?? 0, page)).toBe('ñ');
    }
  });
});

describe('profiles', () => {
  it('gives each family its own columns and code page number', () => {
    expect(EPSON).toMatchObject({
      dialect: 'escpos',
      columns: 42,
      codePage: 'cp850',
      codePageId: 2,
    });
    expect(GENERIC).toMatchObject({ columns: 48, codePageId: 2, cancelKanji: true });
    // A Star printer in its own mode has no PC850: PC858 is the same page with the euro sign.
    expect(STAR).toMatchObject({ dialect: 'star', columns: 48, codePage: 'cp858', codePageId: 4 });
    expect(resolveProfile({ model: 'epson', paper: 58 }).columns).toBe(30);
    expect(resolveProfile({ model: 'generic', paper: 58 }).columns).toBe(32);
  });

  it('keeps a chosen value the model can do and drops one it cannot', () => {
    expect(resolveProfile({ model: 'epson', paper: 80, columns: 48 }).columns).toBe(48);
    expect(resolveProfile({ model: 'epson', paper: 80, columns: 99 }).columns).toBe(42);
    expect(resolveProfile({ model: 'star-line', paper: 80, codePage: 'cp850' }).codePage).toBe(
      'cp858',
    );
    expect(resolveProfile({ model: 'generic', paper: 80, codePage: 'cp1252' }).codePageId).toBe(16);
    expect(codePagesOf('star-line')).toEqual(['cp858', 'cp1252', 'cp437', 'ascii']);
  });

  it('sends no code page command for plain ASCII', () => {
    const profile = resolveProfile({ model: 'epson', paper: 80, codePage: 'ascii' });
    expect(profile.codePageId).toBeNull();
    expect(hex(encodeTicket(ticket([]), profile))).toBe('1b 40 1b 52 00');
  });

  it('resolves how a beeper is rung from the family', () => {
    const beep = (settings: Parameters<typeof resolveProfile>[0]) => resolveProfile(settings).beep;
    expect(beep({ model: 'epson', paper: 80 })).toBe('none');
    expect(beep({ model: 'epson', paper: 80, beeper: 'builtin' })).toBe('drawer-pulse');
    expect(beep({ model: 'generic', paper: 80, beeper: 'builtin' })).toBe('esc-b');
    expect(beep({ model: 'star-line', paper: 80, beeper: 'builtin' })).toBe('star-buzzer');
    expect(beep({ model: 'generic', paper: 80, beeper: 'drawer-port' })).toBe('drawer-pulse');
  });
});

describe('composeTicket', () => {
  it('wraps text at spaces and keeps an indent on every line', () => {
    expect(lines([text('   + Doble tortilla de maíz azul con queso')], 20)).toEqual([
      '   + Doble tortilla',
      '   de maíz azul con',
      '   queso',
    ]);
  });

  it('centres and right-aligns within the paper', () => {
    expect(lines([center('Hola'), text('Fin', { align: 'right' })], 10)).toEqual([
      '   Hola',
      '       Fin',
    ]);
  });

  it('puts a value at the right edge of the first line of its label', () => {
    expect(lines([row('2 Taco al pastor con queso extra y piña', '$56.00')], 24)).toEqual([
      '2 Taco al pastor  $56.00',
      '  con queso extra',
      '  y piña',
    ]);
  });

  it('pads a row to the full width, counting columns and not bytes', () => {
    const [line] = lines([row('Año', '13:42')], 32);
    expect(line).toBe(`Año${' '.repeat(24)}13:42`);
  });

  it('moves the value below when the label would get less than a third of the line', () => {
    expect(lines([row('Mesa 4 · 3 pers.', 'Atendió María Fernanda')], 32)).toEqual([
      'Mesa 4 · 3 pers.',
      '          Atendió María Fernanda',
    ]);
  });

  it('halves the room of a double-width line', () => {
    const composed = composeTicket(ticket([center('COCINA BARRA', { size: 'big' })]), {
      columns: 16,
      codePage: 'cp850',
    });
    expect(composed.lines.map((line) => line.text)).toEqual(['COCINA', 'BARRA']);
    expect(composed.lines.map((line) => line.pad)).toEqual([1, 1]);
  });

  it('cuts a word that is longer than the line instead of dropping it', () => {
    expect(lines([text('Supercalifragilístico')], 8)).toEqual(['Supercal', 'ifragilí', 'stico']);
  });

  it('draws rules and blank lines', () => {
    expect(lines([rule(), blank(2), rule('=')], 6)).toEqual(['------', '', '', '======']);
  });

  it('replaces what the code page lacks before measuring, so columns stay aligned', () => {
    const composed = composeTicket(ticket([row('Café “solo” — €', '$1.00')]), {
      columns: 32,
      codePage: 'cp850',
    });
    expect(composed.lines[0]?.text).toBe(`Café "solo" - EUR${' '.repeat(10)}$1.00`);
  });

  it('gives an inverted line a margin inside its black box', () => {
    const composed = composeTicket(ticket([center('ADICIÓN', { invert: true })]), {
      columns: 20,
      codePage: 'cp850',
    });
    expect(composed.lines[0]).toMatchObject({ text: ' ADICIÓN ', pad: 5, invert: true });
  });

  it('marks a reprint at the top and at the bottom, and never an empty job', () => {
    const copy = ticket([text('Comanda')], { copy: true });
    expect(ticketToText(composeTicket(copy, { columns: 20, codePage: 'cp850' }))).toEqual([
      '    REIMPRESIÓN',
      'Comanda',
      '    REIMPRESIÓN',
    ]);
    const drawer = ticket([], { copy: true });
    expect(composeTicket(drawer, { columns: 20, codePage: 'cp850' }).lines).toEqual([]);
  });
});

describe('encodeTicket, ESC/POS', () => {
  const body = (profile: PrinterProfile, blocks: Ticket['blocks'], extra: Partial<Ticket> = {}) =>
    hex(encodeTicket(ticket(blocks, extra), profile));

  it('starts every job by resetting the printer and choosing the code page', () => {
    // ESC @, ESC R 0, ESC t 2
    expect(body(EPSON, [])).toBe('1b 40 1b 52 00 1b 74 02');
    // A generic printer first leaves the two-byte character mode: FS .
    expect(body(GENERIC, [])).toBe('1b 40 1b 52 00 1c 2e 1b 74 02');
  });

  it('sends a style command only when a line differs from the one before', () => {
    const out = body(EPSON, [
      text('a', { bold: true, size: 'tall' }),
      text('b', { bold: true, size: 'tall' }),
      text('c'),
    ]);
    expect(out).toBe(
      [
        '1b 40 1b 52 00 1b 74 02',
        '1d 21 01 1b 45 01 61 0a', // GS ! 1 (double height), ESC E 1, "a"
        '62 0a', // "b": nothing changed
        '1d 21 00 1b 45 00 63 0a', // back to normal, "c"
        '1d 56 42 00', // GS V 66 0: feed to the cutter, partial cut
      ].join(' '),
    );
  });

  it('inverts the words and not the padding around them', () => {
    const out = body(EPSON, [center('X', { invert: true })], { cut: false });
    // 19 spaces (42 columns, " X " centred), GS B 1, " X ", GS B 0
    expect(out).toContain(`${'20 '.repeat(19)}1d 42 01 20 58 20 1d 42 00 0a`);
  });

  it('encodes sizes as GS ! with width in the high half', () => {
    const size = (value: 'tall' | 'wide' | 'big') =>
      body(EPSON, [text('x', { size: value })], { cut: false });
    expect(size('tall')).toContain('1d 21 01');
    expect(size('wide')).toContain('1d 21 10');
    expect(size('big')).toContain('1d 21 11');
  });

  it('cuts as the printer is set: partial, full, or a feed to the tear bar', () => {
    const end = (cut: 'partial' | 'full' | 'none') =>
      body(resolveProfile({ model: 'epson', paper: 80, cut }), [text('x')]).slice(-11);
    expect(end('partial')).toBe('1d 56 42 00');
    expect(end('full')).toBe('1d 56 41 00');
    expect(end('none')).toBe('0a 1b 64 04');
  });

  it('pulses the drawer first, on the pin the printer is set to', () => {
    expect(body(EPSON, [text('x')], { openDrawer: true })).toContain('1b 74 02 1b 70 00 19 fa 78');
    const pin5 = resolveProfile({ model: 'epson', paper: 80, drawerPin: 5 });
    expect(body(pin5, [], { openDrawer: true })).toBe('1b 40 1b 52 00 1b 74 02 1b 70 01 19 fa');
  });

  it('rings after the cut, only on a printer that has a beeper', () => {
    const kitchen = [text('x')];
    expect(body(EPSON, kitchen, { beep: true }).endsWith('1d 56 42 00')).toBe(true);
    const generic = resolveProfile({ model: 'generic', paper: 80, beeper: 'builtin' });
    expect(body(generic, kitchen, { beep: true }).endsWith('1d 56 42 00 1b 42 03 02')).toBe(true);
    const epson = resolveProfile({ model: 'epson', paper: 80, beeper: 'builtin' });
    expect(body(epson, kitchen, { beep: true })).toContain('1d 56 42 00 1b 70 00 32 64');
    const star = resolveProfile({ model: 'star-escpos', paper: 80, beeper: 'builtin' });
    expect(body(star, kitchen, { beep: true }).endsWith('1b 1d 07 01 0a 0a')).toBe(true);
  });

  it('counts the lines of a job', () => {
    expect(countLines(encodeTicket(ticket([text('a'), blank(2), text('b')]), EPSON))).toBe(4);
  });
});

describe('encodeTicket, Star Line Mode', () => {
  it('uses the Star commands for the same ticket', () => {
    const out = hex(
      encodeTicket(
        ticket([text('Ñ', { bold: true, size: 'big' }), center('x', { invert: true })], {
          openDrawer: true,
          beep: true,
        }),
        resolveProfile({ model: 'star-line', paper: 58, beeper: 'builtin' }),
      ),
    );
    expect(out).toBe(
      [
        '1b 40 1b 52 00 1b 1d 74 04', // ESC @, ESC R 0, ESC GS t 4 (PC858)
        '07', // BEL: drawer on device 1
        '1b 69 01 01 1b 45 a5 0a', // ESC i 1 1 (double height and width), ESC E, "Ñ"
        '1b 69 00 00 1b 46', // ESC i 0 0, ESC F
        `${'20 '.repeat(14)}1b 34 20 78 20 1b 35 0a`, // padding, ESC 4, " x ", ESC 5
        '1b 64 03', // ESC d 3: feed to the cutter, partial cut
        '1b 1d 07 01 0a 0a', // ESC GS BEL 1 10 10: the buzzer
      ].join(' '),
    );
  });

  it('opens a second drawer with SUB and cuts fully with ESC d 2', () => {
    const profile = resolveProfile({ model: 'star-line', paper: 80, drawerPin: 5, cut: 'full' });
    const out = hex(encodeTicket(ticket([text('x')], { openDrawer: true }), profile));
    expect(out).toBe('1b 40 1b 52 00 1b 1d 74 04 1a 78 0a 1b 64 02');
  });
});
