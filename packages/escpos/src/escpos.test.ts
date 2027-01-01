import { describe, expect, it } from 'vitest';
import {
  drawerKickBytes,
  encodeText,
  EscPosBuilder,
  type KitchenTicket,
  PAPER_58MM,
  PAPER_80MM,
  renderKitchenTicket,
  wrapText,
} from './index';

const hex = (bytes: Uint8Array): string =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ');

/** True when `needle` appears in `haystack` as a contiguous run of bytes. */
function contains(haystack: Uint8Array, needle: readonly number[]): boolean {
  return indexOf(haystack, needle) !== -1;
}

function indexOf(haystack: Uint8Array, needle: readonly number[], from = 0): number {
  outer: for (let i = from; i <= haystack.length - needle.length; i++) {
    for (const [j, byte] of needle.entries()) {
      if (haystack[i + j] !== byte) continue outer;
    }
    return i;
  }
  return -1;
}

/** The printable lines of a job, decoded back from PC850, with the commands removed. */
function printedLines(bytes: Uint8Array): string[] {
  const text: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    if (byte === 0x1b) {
      const command = bytes[i + 1];
      // ESC p takes three arguments, ESC @ none, the others used here take one.
      i += command === 0x70 ? 4 : command === 0x40 ? 1 : 2;
    } else if (byte === 0x1d) {
      i += bytes[i + 1] === 0x56 ? 3 : 2; // GS V m n, GS ! n
    } else {
      text.push(byte);
    }
  }
  return decodePc850(text).split('\n');
}

/** Bytes 0x80 to 0xFF of PC850 as Python's `cp850` codec decodes them: an independent reference. */
const PC850_REFERENCE = Array.from(
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
    '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00AD±‗¾¶§÷¸°¨·¹³²■\u00A0',
);

function decodePc850(bytes: readonly number[]): string {
  return bytes
    .map((b) => (b < 0x80 ? String.fromCharCode(b) : (PC850_REFERENCE[b - 0x80] ?? '?')))
    .join('');
}

describe('encodeText', () => {
  it('keeps ASCII as it is', () => {
    expect(hex(encodeText('Mesa 4', 'cp850'))).toBe('4d 65 73 61 20 34');
  });

  it('encodes Spanish lower case in PC850', () => {
    // á é í ó ú ñ ü ¿ ¡ at their PC850 positions
    expect(hex(encodeText('áéíóúñü¿¡', 'cp850'))).toBe('a0 82 a1 a2 a3 a4 81 a8 ad');
  });

  it('encodes Spanish upper case in PC850, which PC437 cannot print', () => {
    expect(hex(encodeText('ÁÉÍÓÚÑÜ', 'cp850'))).toBe('b5 90 d6 e0 e9 a5 9a');
  });

  it('encodes the same text in Windows-1252 for printers that prefer it', () => {
    expect(hex(encodeText('ñÑá¿€', 'cp1252'))).toBe('f1 d1 e1 bf 80');
  });

  it('has the euro sign in PC858 only', () => {
    expect(hex(encodeText('€', 'cp858'))).toBe('d5');
    expect(decodePc850([...encodeText('€', 'cp850')])).toBe('EUR');
  });

  it('joins a letter and a combining accent into one byte', () => {
    expect(hex(encodeText('ñ', 'cp850'))).toBe('a4'); // n + combining tilde = ñ
  });

  it('prints something sensible for characters the printer lacks', () => {
    const out = decodePc850([...encodeText('“Hola” — 🌮', 'cp850')]);
    expect(out).toBe('"Hola" - ?');
  });

  it('prints an arrow as "->" (TM-2258: "Fondo corregido: $50.00 → $500.00")', () => {
    for (const page of ['cp850', 'cp858', 'cp1252', 'ascii'] as const) {
      expect(String.fromCharCode(...encodeText('$50.00 → $500.00', page))).toBe(
        '$50.00 -> $500.00',
      );
    }
  });
});

describe('wrapText', () => {
  it('breaks at spaces', () => {
    expect(wrapText('Taco de asada con queso extra', 12)).toEqual([
      'Taco de',
      'asada con',
      'queso extra',
    ]);
  });

  it('cuts a word that is longer than the line', () => {
    expect(wrapText('Supercalifragilístico', 8)).toEqual(['Supercal', 'ifragilí', 'stico']);
  });

  it('keeps an empty line', () => {
    expect(wrapText('', 10)).toEqual(['']);
  });

  it('keeps the indent on every wrapped line', () => {
    expect(wrapText('   + Doble tortilla', 12)).toEqual(['   + Doble', '   tortilla']);
  });
});

describe('EscPosBuilder', () => {
  it('starts a job by resetting the printer and selecting the code page', () => {
    expect(hex(new EscPosBuilder(PAPER_80MM).init().build())).toBe('1b 40 1b 52 00 1b 74 02');
  });

  it('emits the standard commands', () => {
    const b = new EscPosBuilder();
    expect(hex(b.bold(true).bold(false).build())).toBe('1b 45 01 1b 45 00');
    expect(hex(new EscPosBuilder().align('center').build())).toBe('1b 61 01');
    expect(hex(new EscPosBuilder().size(2, 2).build())).toBe('1d 21 11');
    expect(hex(new EscPosBuilder().size(1, 2).build())).toBe('1d 21 01');
    expect(hex(new EscPosBuilder().feed(3).build())).toBe('1b 64 03');
    expect(hex(new EscPosBuilder().cut().build())).toBe('1d 56 42 00');
  });

  it('pulses the cash drawer on pin 2 by default and pin 5 on request', () => {
    expect(hex(drawerKickBytes())).toBe('1b 70 00 19 fa');
    expect(hex(drawerKickBytes(5))).toBe('1b 70 01 19 fa');
  });

  it('pads a row to the full paper width', () => {
    const out = new EscPosBuilder(PAPER_58MM).row('Año', '13:42').build();
    expect(out.length).toBe(32 + 1);
    expect(printedLines(out)[0]).toBe(`Año${' '.repeat(24)}13:42`);
  });

  it('fits half as many columns when the text is double width', () => {
    const b = new EscPosBuilder(PAPER_58MM);
    expect(b.columns).toBe(32);
    expect(b.size(2, 2).columns).toBe(16);
  });
});

describe('renderKitchenTicket', () => {
  const ticket: KitchenTicket = {
    station: 'Cocina',
    folio: 'B-0017',
    destination: 'Mesa 4',
    waiter: 'Ana Núñez',
    time: '13:42',
    lines: [
      { qty: '4', name: 'Taco al pastor', modifiers: ['Maíz'], note: null },
      {
        qty: '2',
        name: 'Taco de asada',
        modifiers: ['Harina', 'Queso'],
        note: 'Sin cebolla, ¡bien dorado!',
      },
      { qty: '1', name: 'Piña asada con jalapeño', modifiers: [], note: null },
    ],
  };

  it('prints the station, the table and every line with its modifiers and note', () => {
    expect(printedLines(renderKitchenTicket(ticket))).toEqual([
      'COCINA',
      'Mesa 4',
      `Folio B-0017${' '.repeat(31)}13:42`,
      'Mesero: Ana Núñez',
      '-'.repeat(48),
      '4 x Taco al pastor',
      '   + Maíz',
      '2 x Taco de asada',
      '   + Harina',
      '   + Queso',
      '   ** SIN CEBOLLA, ¡BIEN DORADO! **',
      '1 x Piña asada con jalapeño',
      '-'.repeat(48),
      '',
    ]);
  });

  it('sends accents and ñ as single PC850 bytes, never as UTF-8', () => {
    const bytes = renderKitchenTicket(ticket);
    expect(contains(bytes, [0x50, 0x69, 0xa4, 0x61])).toBe(true); // "Piña"
    expect(contains(bytes, [0x4e, 0xa3, 0xa4, 0x65, 0x7a])).toBe(true); // "Núñez"
    expect(contains(bytes, [0xc3])).toBe(false); // the first byte of every UTF-8 accent
  });

  it('prints each dish in bold and turns bold off afterwards', () => {
    const bytes = renderKitchenTicket(ticket);
    const dish = indexOf(bytes, [...encodeText('4 x Taco al pastor', 'cp850')]);
    const boldOn = bytes.lastIndexOf(0x45, dish);
    expect([bytes[boldOn - 1], bytes[boldOn], bytes[boldOn + 1]]).toEqual([0x1b, 0x45, 0x01]);
    expect(indexOf(bytes, [0x1b, 0x45, 0x00], dish)).toBeGreaterThan(dish);
  });

  it('starts with a reset and ends with a cut', () => {
    const bytes = renderKitchenTicket(ticket);
    expect(hex(bytes.slice(0, 2))).toBe('1b 40');
    expect(hex(bytes.slice(-4))).toBe('1d 56 42 00');
  });

  it('does not cut or open the drawer unless asked', () => {
    const bytes = renderKitchenTicket(ticket, { cut: false });
    expect(contains(bytes, [0x1d, 0x56])).toBe(false);
    expect(contains(bytes, [0x1b, 0x70])).toBe(false);
  });

  it('opens the drawer after the cut when asked', () => {
    const bytes = renderKitchenTicket(ticket, { openDrawer: true });
    expect(hex(bytes.slice(-9))).toBe('1d 56 42 00 1b 70 00 19 fa');
  });

  it('wraps long dish names on 58 mm paper', () => {
    const lines = printedLines(renderKitchenTicket(ticket, { profile: PAPER_58MM }));
    expect(lines).toContain('   ** SIN CEBOLLA, ¡BIEN DORADO!');
    expect(lines).toContain('   **');
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(32);
  });
});
