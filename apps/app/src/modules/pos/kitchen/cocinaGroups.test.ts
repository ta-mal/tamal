import { describe, expect, it } from 'vitest';
import type { KitchenLineView } from '../../../local/kitchenDocs';
import { eachLine, groupLines, isBigTicket, rowAction } from './cocinaGroups';

function line(id: string, patch: Partial<KitchenLineView> = {}): KitchenLineView {
  return {
    id,
    qty: '1',
    name: 'Pastor',
    modifiers: [],
    note: null,
    allergy: null,
    seat: null,
    voided: false,
    soldOut: false,
    replaced: false,
    done: false,
    doneBy: [],
    plates: 1,
    movable: true,
    change: null,
    ...patch,
  };
}
describe('groupLines (#1924)', () => {
  it('puts the same dish in one row with the count', () => {
    const rows = groupLines([line('a'), line('b'), line('c', { name: 'Gringa' })]);
    expect(rows.map((r) => [r.qty, r.line.name, r.lines.length])).toEqual([
      ['2', 'Pastor', 2],
      ['1', 'Gringa', 1],
    ]);
  });

  it('keeps a typed off-menu dish apart from the menu dish of the same name (#1930)', () => {
    const rows = groupLines([line('a'), line('b'), line('c')], (l) => l.id === 'c');
    expect(rows.map((r) => [r.qty, r.lines.map((l) => l.id)])).toEqual([
      ['2', ['a', 'b']],
      ['1', ['c']],
    ]);
  });

  it('adds the quantities of lines that already hold more than one', () => {
    const rows = groupLines([line('a', { qty: '2' }), line('b', { qty: '3' })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.qty).toBe('5');
  });

  it('keeps apart a different option, note, allergy or mark', () => {
    const rows = groupLines([
      line('a'),
      line('b', { modifiers: ['Sin cebolla'] }),
      line('c', { note: 'poco picante' }),
      line('d', { allergy: 'Cacahuate' }),
      line('f', { voided: true }),
      line('g', { replaced: true }),
      line('h', { soldOut: true }),
    ]);
    expect(rows).toHaveLength(7);
  });

  // #1831 with #1924: "CAMBIO: sin aguacate" belongs to the one dish whose extras changed; a
  // dish that now reads alike but never changed is its own row.
  it('keeps a dish whose extras changed apart from one that did not', () => {
    const rows = groupLines([line('a'), line('b', { change: 'sin aguacate' })]);
    expect(rows.map((r) => [r.qty, r.line.change])).toEqual([
      ['1', null],
      ['1', 'sin aguacate'],
    ]);
  });

  // #2004: the seat and the done state no longer split a row (`cocinaSeats.test.ts`).
  it('keeps a done line and another seat in the same row', () => {
    const rows = groupLines([line('a', { done: true }), line('b'), line('e', { seat: 2 })]);
    expect(rows).toHaveLength(1);
  });

  it('never adds a weight', () => {
    const rows = groupLines([line('a', { qty: '0.35 kg' }), line('b', { qty: '0.35 kg' })]);
    expect(rows).toHaveLength(2);
  });
});

describe('rowAction (#1924)', () => {
  const a = line('a');
  const b = line('b');
  const other = line('c', { name: 'Gringa' });

  it('is the ticket Listo when the row is all that is left to make', () => {
    expect(rowAction([a, b], [a, b])).toBe('ready');
  });

  it('writes each line when something else is still to make', () => {
    expect(rowAction([a, b], [a, b, other])).toBe('each');
  });

  it('writes each line to take a done row back, and for a single line', () => {
    expect(rowAction([line('a', { done: true }), line('b', { done: true })], [other])).toBe('each');
    expect(rowAction([a], [a])).toBe('each');
  });
});

describe('eachLine (#1924)', () => {
  const lines = [line('a'), line('b'), line('c')];

  it('writes every plate in order when each saves', async () => {
    const seen: string[] = [];
    await eachLine(lines, (l) => {
      seen.push(l.id);
      return Promise.resolve(true);
    });
    expect(seen).toEqual(['a', 'b', 'c']);
  });

  it('stops at the first plate that fails, so a later one never hides its message', async () => {
    const seen: string[] = [];
    await eachLine(lines, (l) => {
      seen.push(l.id);
      return Promise.resolve(l.id !== 'b');
    });
    expect(seen).toEqual(['a', 'b']);
  });
});

describe('isBigTicket (#1924)', () => {
  it('is a ticket with more than 4 rows', () => {
    expect(isBigTicket(4)).toBe(false);
    expect(isBigTicket(5)).toBe(true);
  });
});
