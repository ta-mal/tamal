import { describe, expect, it } from 'vitest';
import { type Actor, openOrder } from './orderDocs';
import { hasChip, setTableNote, TABLE_NOTE_MAX, toggleTableNote } from './tableNote';

const LOCATION = {
  id: '00000000-0000-0000-0000-000000000001',
  timezone: 'America/Mexico_City',
  business_day_cutoff: '05:00:00',
};
const ACTOR: Actor = { by: 'w1', deviceId: 'd1', now: Date.parse('2026-12-28T20:00:00Z') };
const table = () =>
  openOrder({ location: LOCATION, folio: 'A-0001', table: { id: 'T3', label: '3' } }, ACTOR);

describe('toggleTableNote: a quick chip of "Nota de mesa" (#1883)', () => {
  it('a chip on a table with no note is the note', () => {
    expect(toggleTableNote(null, 'Silla para bebé')).toBe('Silla para bebé');
  });

  it('a second chip is added after the first, and a chip already there comes off', () => {
    expect(toggleTableNote('Silla para bebé', 'Cumpleaños')).toBe('Silla para bebé, Cumpleaños');
    expect(toggleTableNote('Silla para bebé, Cumpleaños', 'Silla para bebé')).toBe('Cumpleaños');
  });

  it('the last chip taken off leaves no note', () => {
    expect(toggleTableNote('Prisa', 'Prisa')).toBeNull();
  });

  it('reads the " / " a table join puts between two notes as a separator too', () => {
    expect(hasChip('Prisa / Silla para bebé', 'Silla para bebé')).toBe(true);
    expect(toggleTableNote('Prisa / Silla para bebé', 'Silla para bebé')).toBe('Prisa');
    expect(toggleTableNote('Prisa / Cumpleaños', 'Silla para bebé')).toBe(
      'Prisa, Cumpleaños, Silla para bebé',
    );
  });

  it('typed text stays as typed beside the chips', () => {
    expect(toggleTableNote('Mesa junto a la ventana', 'Prisa')).toBe(
      'Mesa junto a la ventana, Prisa',
    );
  });
});

describe('setTableNote (#1883)', () => {
  it('writes the note on an open table order with its own clock', () => {
    const noted = setTableNote(table(), 'Silla para bebé', ACTOR);
    expect(noted.note).toBe('Silla para bebé');
    expect(noted.changed_at?.note).toBe('2026-12-28T20:00:00.000Z');
  });

  it('is refused on an order with no table and on a closed order', () => {
    const takeout = openOrder({ location: LOCATION, folio: 'A-0002', table: null }, ACTOR);
    expect(() => setTableNote(takeout, 'Prisa', ACTOR)).toThrow(/no table/u);
    expect(() => setTableNote({ ...table(), status: 'closed' }, 'Prisa', ACTOR)).toThrow();
  });

  it('a note said before the first dish goes into the order as it opens, with no clock yet', () => {
    const opened = openOrder(
      {
        location: LOCATION,
        folio: 'A-0003',
        table: { id: 'T3', label: '3' },
        note: ' Silla para bebé ',
      },
      ACTOR,
    );
    expect(opened.note).toBe('Silla para bebé');
    expect(opened.changed_at?.note).toBeNull();
    const takeout = openOrder(
      { location: LOCATION, folio: 'A-0004', table: null, note: 'Prisa' },
      ACTOR,
    );
    expect(takeout.note).toBeNull();
  });

  it('refuses a note longer than the contract takes, never cuts it', () => {
    expect(() => setTableNote(table(), 'x'.repeat(TABLE_NOTE_MAX + 1), ACTOR)).toThrow();
  });
});
