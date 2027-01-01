import { describe, expect, it } from 'vitest';
import type { KitchenLineView } from '../../../local/kitchenDocs';
import { groupLines, tapLines } from './cocinaGroups';

/**
 * #2004 (waiter loop r102, proposed, recommended default "cocina-agrupa"): a table of 12 rung by
 * seat reaches Cocina as one row per dish and options, "9 × Gringa" with its seats under it, not
 * 12 loose rows in rung order. Each line keeps its own state: one seat can be marked alone.
 */
function line(id: string, patch: Partial<KitchenLineView> = {}): KitchenLineView {
  return {
    id,
    qty: '1',
    perKilo: null,
    name: 'Gringa',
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
    change: null,
    ...patch,
  };
}

/** The round of r102: seat 12 rung first, then 1 to 8 plain, 9 to 11 "Sin cebolla". */
function familyRound(): KitchenLineView[] {
  const order = [12, 1, 9, 2, 3, 4, 5, 6, 7, 8, 10, 11];
  return order.map((seat) =>
    line(`s${String(seat)}`, { seat, note: seat >= 9 && seat <= 11 ? 'Sin cebolla' : null }),
  );
}

describe('groupLines across seats (#2004)', () => {
  it('turns a 12-seat round into "9 Gringa" and "3 Gringa sin cebolla", seats in order', () => {
    const rows = groupLines(familyRound());
    expect(rows.map((r) => [r.qty, r.line.note])).toEqual([
      ['9', null],
      ['3', 'Sin cebolla'],
    ]);
    expect(rows[0]?.seats.map((s) => s.seat)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 12]);
    expect(rows[1]?.seats.map((s) => s.seat)).toEqual([9, 10, 11]);
  });

  it('keeps the same dish with different options apart', () => {
    const rows = groupLines([
      line('a', { seat: 1 }),
      line('b', { seat: 2, modifiers: ['Chica'] }),
      line('c', { seat: 3, modifiers: ['Chica', 'Sin hielo'] }),
      line('d', { seat: 4, modifiers: ['Chica'] }),
    ]);
    expect(rows.map((r) => [r.qty, r.line.modifiers.join('+')])).toEqual([
      ['1', ''],
      ['2', 'Chica'],
      ['1', 'Chica+Sin hielo'],
    ]);
  });

  it('leaves a cancelled line out of the live row and its seats', () => {
    const rows = groupLines([
      line('a', { seat: 1 }),
      line('b', { seat: 2, voided: true }),
      line('c', { seat: 3 }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.qty).toBe('2');
    expect(rows[0]?.seats.map((s) => s.seat)).toEqual([1, 3]);
    expect(rows[1]?.line.voided).toBe(true);
  });

  it('keeps one row when some seats are done, each line with its own state', () => {
    const rows = groupLines([
      line('a', { seat: 1, done: true }),
      line('b', { seat: 2 }),
      line('c', { seat: 3, done: true }),
    ]);
    expect(rows).toHaveLength(1);
    const seats = rows[0]?.seats ?? [];
    expect(seats.map((s) => [s.seat, s.lines.map((l) => l.done)])).toEqual([
      [1, [true]],
      [2, [false]],
      [3, [true]],
    ]);
  });

  it('puts the lines of one seat together, and the dishes with no seat first', () => {
    const rows = groupLines([
      line('a', { seat: 2 }),
      line('b'),
      line('c', { seat: 2, qty: '2', plates: 2 }),
    ]);
    expect(rows[0]?.qty).toBe('4');
    expect(rows[0]?.seats.map((s) => [s.seat, s.lines.length, s.plates])).toEqual([
      [null, 1, 1],
      [2, 2, 3],
    ]);
  });

  it('splits the done plates off a row with no seat buttons, so the count is what is left', () => {
    const rows = groupLines([
      line('a', { done: true }),
      line('b'),
      line('c'),
      line('d', { seat: 4, done: true }),
      line('e', { seat: 4, name: 'Taco' }),
    ]);
    // "Gringa": seats "no seat" and 4 are two seat buttons, so it stays one row.
    expect(rows.map((r) => [r.line.name, r.qty, r.lines.map((l) => l.done)])).toEqual([
      ['Gringa', '4', [true, false, false, true]],
      ['Taco', '1', [false]],
    ]);
    const plain = groupLines([line('a'), line('b', { done: true }), line('c')]);
    expect(plain.map((r) => [r.qty, r.line.done])).toEqual([
      ['2', false],
      ['1', true],
    ]);
    // The row whose first line is done comes first, as that dish's first line did.
    const doneFirst = groupLines([line('a', { done: true }), line('b'), line('c')]);
    expect(doneFirst.map((r) => [r.qty, r.line.done])).toEqual([
      ['1', true],
      ['2', false],
    ]);
  });

  it('lists no seats when no line of the row has one', () => {
    expect(groupLines([line('a'), line('b')])[0]?.seats).toEqual([]);
  });
});

describe('tapLines (#2004)', () => {
  const done = (l: KitchenLineView) => l.done;

  it('marks only what is still to make when part of the row is done', () => {
    const lines = [line('a', { done: true }), line('b'), line('c')];
    expect(tapLines(lines, done).map((l) => l.id)).toEqual(['b', 'c']);
  });

  it('takes every line back when the whole row is done', () => {
    const lines = [line('a', { done: true }), line('b', { done: true })];
    expect(tapLines(lines, done).map((l) => l.id)).toEqual(['a', 'b']);
  });
});
