import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { DraftLine } from '../db/store';
import { uuidv7 } from '../uuid';
import { ticketFromDraft } from './ticket';
import { toBase64 } from '../platform/shells/capacitor';
import { parsePrinterAddress } from './transport';

describe('parsePrinterAddress', () => {
  it('uses port 9100 when none is given', () => {
    expect(parsePrinterAddress('192.168.1.50')).toEqual({ host: '192.168.1.50', port: 9100 });
  });

  it('accepts a port and ignores spaces around', () => {
    expect(parsePrinterAddress(' cocina.local:9101 ')).toEqual({
      host: 'cocina.local',
      port: 9101,
    });
  });

  it('refuses nonsense', () => {
    expect(parsePrinterAddress('')).toBeNull();
    expect(parsePrinterAddress('http://192.168.1.50')).toBeNull();
    expect(parsePrinterAddress('192.168.1.50:70000')).toBeNull();
  });
});

describe('toBase64', () => {
  it('carries every byte value across the bridge', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const decoded = Uint8Array.from(atob(toBase64(bytes)), (c) => c.charCodeAt(0));
    expect(decoded).toEqual(bytes);
  });
});

describe('ticketFromDraft', () => {
  const line = (menuItemId: string, name: string): DraftLine => ({
    id: uuidv7(),
    menu_item_id: menuItemId,
    name,
    unit_price: centavos(2800),
    station_id: 's1',
    created_at: '2026-12-01T19:00:00.000Z',
  });

  it('groups equal dishes and keeps the order of the first tap', () => {
    const ticket = ticketFromDraft(
      [line('i1', 'Taco al pastor'), line('i2', 'Agua de piña'), line('i1', 'Taco al pastor')],
      {
        station: 'Cocina',
        destination: 'Mesa 4',
        waiter: 'Ana',
        now: new Date(2026, 11, 1, 13, 42),
        firstNote: 'Sin cebolla',
      },
    );
    expect(ticket.lines).toEqual([
      { qty: '2', name: 'Taco al pastor', modifiers: [], note: 'Sin cebolla' },
      { qty: '1', name: 'Agua de piña', modifiers: [], note: null },
    ]);
    expect(ticket.time).toBe('13:42');
    expect(ticket.station).toBe('Cocina');
  });
});

describe('uuidv7', () => {
  it('has the version and variant bits of RFC 9562', () => {
    expect(uuidv7()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('starts with the time, so later ids sort after earlier ones', () => {
    // A minute from now, not a date written here: ids never go back in time, so an instant
    // that the clock has already passed (as 2026-12-01 19:00 UTC was, until it came) is
    // answered with the time of the id made before it.
    const soon = Date.now() + 60_000;
    const early = uuidv7(soon);
    const late = uuidv7(soon + 1000);
    expect(early < late).toBe(true);
    expect(parseInt(early.replace(/-/g, '').slice(0, 12), 16)).toBe(soon);
  });
});
