import type { MenuItem } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { soldOutCount, soldOutLine, soldOutOnly } from './soldOutView';

const ZONE = 'America/Mexico_City';
// 2026-12-28 20:40 UTC is 14:40 in Mexico City (UTC-6, no daylight saving).
const NOW = Date.parse('2026-12-28T20:40:00Z');
const BETO = '11111111-1111-4111-8111-111111111111';
const names = new Map([[BETO, 'Beto']]);

const dish = (name: string, extra: Partial<MenuItem> = {}): MenuItem =>
  ({ id: name, name, is_available: true, sold_out: null, ...extra }) as MenuItem;
const out = (name: string, sold_out: Exclude<MenuItem['sold_out'], undefined>): MenuItem =>
  dish(name, { is_available: false, sold_out });
const mark = (by: string | null, since: string | null) => ({ by, since, ends_at: null });

describe('the sold-out filter and its count (#1967)', () => {
  const menu = [
    dish('Gringa'),
    out('Cerveza Corona', mark(BETO, '2026-12-28T20:32:00Z')),
    dish('Pozole'),
    out('Flan', mark(null, null)),
  ];

  it('counts only the dishes that are out', () => {
    expect(soldOutCount(menu)).toBe(2);
    expect(soldOutCount([dish('Gringa')])).toBe(0);
  });

  it('keeps only the dishes that are out, in the menu order', () => {
    expect(soldOutOnly(menu).map((d) => d.name)).toEqual(['Cerveza Corona', 'Flan']);
  });
});

describe('who marked it and when (#1967)', () => {
  it('says the person and the time of the day in the location zone', () => {
    const item = out('Cerveza Corona', mark(BETO, '2026-12-28T20:32:00Z'));
    expect(soldOutLine(item, names, ZONE, NOW)).toBe('Agotado por Beto · 14:32');
  });

  it('names the day when the mark is from another day', () => {
    const item = out('Flan', mark(BETO, '2026-12-27T03:04:00Z'));
    expect(soldOutLine(item, names, ZONE, NOW)).toBe('Agotado por Beto · 26 dic 21:04');
  });

  it('says it was the back office when no person is on the mark', () => {
    const item = out('Flan', mark(null, '2026-12-28T20:32:00Z'));
    expect(soldOutLine(item, names, ZONE, NOW)).toBe('Agotado desde el administrador · 14:32');
  });

  it('leaves out a person nobody can name and a time the server kept no clock for', () => {
    expect(soldOutLine(out('A', mark('x', '2026-12-28T20:32:00Z')), names, ZONE, NOW)).toBe(
      'Agotado · 14:32',
    );
    expect(soldOutLine(out('B', mark(BETO, null)), names, ZONE, NOW)).toBe('Agotado por Beto');
    expect(soldOutLine(out('C', null), names, ZONE, NOW)).toBe('Agotado');
  });
});
