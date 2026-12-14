import type { Area, Station, Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { S } from '../../strings';
import {
  checkLabel,
  checkName,
  dropRow,
  labelTaken,
  MAX_LABEL,
  MAX_NAME,
  moveInOrder,
  nextSortOrder,
  orderedAreas,
  orderedStations,
  orderedTables,
  parseSeats,
  replaceRow,
} from './floor';

const area = (id: string, name: string, sort_order = 0, version = 1): Area => ({
  id,
  location_id: 'loc',
  name,
  sort_order,
  is_active: true,
  version,
});
const table = (id: string, label: string, sort_order = 0, area_id = 'a1'): Table => ({
  id,
  area_id,
  label,
  seats: null,
  sort_order,
  is_active: true,
  version: 1,
});
const station = (id: string, name: string, kind: Station['kind'] = 'kitchen'): Station => ({
  id,
  location_id: 'loc',
  name,
  kind,
  is_active: true,
  version: 1,
});

describe('the order the manager and the POS both read', () => {
  it('areas go by their number, then by name', () => {
    const rows = [area('c', 'Terraza', 2), area('b', 'Barra', 0), area('a', 'Salón', 0)];
    expect(orderedAreas(rows).map((r) => r.name)).toEqual(['Barra', 'Salón', 'Terraza']);
  });

  it('tables read 2 before 10, not "10" before "2"', () => {
    const rows = [table('1', '10'), table('2', '2'), table('3', '1')];
    expect(orderedTables(rows).map((r) => r.label)).toEqual(['1', '2', '10']);
  });

  it('a table number beats its label', () => {
    const rows = [table('1', '1', 5), table('2', '9', 1)];
    expect(orderedTables(rows).map((r) => r.label)).toEqual(['9', '1']);
  });

  it('stations go by name, accents ignored', () => {
    const rows = [station('1', 'Parrilla'), station('2', 'Álamo'), station('3', 'Barra', 'bar')];
    expect(orderedStations(rows).map((r) => r.name)).toEqual(['Álamo', 'Barra', 'Parrilla']);
  });

  it('never changes the list it was given', () => {
    const rows = [area('b', 'B', 1), area('a', 'A', 0)];
    orderedAreas(rows);
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
  });
});

describe('moving a row up or down', () => {
  const rows = [area('a', 'A', 0), area('b', 'B', 1), area('c', 'C', 2)];

  it('swaps two neighbours and touches only those two', () => {
    expect(moveInOrder(rows, 'b', -1)).toEqual([
      { id: 'b', sort_order: 0 },
      { id: 'a', sort_order: 1 },
    ]);
    expect(moveInOrder(rows, 'b', 1)).toEqual([
      { id: 'b', sort_order: 2 },
      { id: 'c', sort_order: 1 },
    ]);
  });

  it('does nothing past either end, or for a row that is not there', () => {
    expect(moveInOrder(rows, 'a', -1)).toEqual([]);
    expect(moveInOrder(rows, 'c', 1)).toEqual([]);
    expect(moveInOrder(rows, 'zzz', 1)).toEqual([]);
  });

  it('gives every row its own number when they all share one (the default 0)', () => {
    const flat = [area('a', 'A'), area('b', 'B'), area('c', 'C')];
    // Moving C up: the order becomes A, C, B, so C is 1 and B is 2; A keeps 0.
    expect(moveInOrder(flat, 'c', -1)).toEqual([
      { id: 'c', sort_order: 1 },
      { id: 'b', sort_order: 2 },
    ]);
  });

  it('keeps the order on screen, even with gaps in the numbers', () => {
    const gaps = [area('a', 'A', 10), area('b', 'B', 20), area('c', 'C', 30)];
    const moves = moveInOrder(gaps, 'c', -1);
    const after = gaps.map((r) => ({ ...r, ...moves.find((m) => m.id === r.id) }));
    expect(orderedAreas(after).map((r) => r.id)).toEqual(['a', 'c', 'b']);
  });

  it('the demo restaurant numbers its tables from 1: a swap writes two rows, not six', () => {
    const six = ['1', '2', '3', '4', '5', '6'].map((l, i) => table(l, l, i + 1));
    const moves = moveInOrder(six, '3', 1);
    expect(moves).toEqual([
      { id: '3', sort_order: 4 },
      { id: '4', sort_order: 3 },
    ]);
  });

  it('never leaves the screen order wrong, whatever numbers the rows share', () => {
    // Rows that share a number are told apart by label, so a plain swap of two numbers could
    // put the moved row on the wrong side of a third row. Every move is applied and read back.
    const cases: Table[][] = [
      [table('x', 'X', 0), table('y', 'Y', 0), table('z', 'A', 1)],
      [table('x', 'B', 0), table('y', 'C', 1), table('z', 'A', 1)],
      [table('x', 'A', 2), table('y', 'B', 2), table('z', 'C', 2)],
      [table('x', 'A', 5), table('y', 'B', 7), table('z', 'C', 9), table('w', 'D', 9)],
    ];
    for (const rows of cases) {
      const shown = orderedTables(rows);
      for (const row of shown) {
        for (const by of [-1, 1] as const) {
          const from = shown.findIndex((r) => r.id === row.id);
          if (from + by < 0 || from + by >= shown.length) continue;
          const moves = moveInOrder(shown, row.id, by);
          const after = shown.map((r) => ({ ...r, ...moves.find((m) => m.id === r.id) }));
          const want = shown.map((r) => r.id);
          const [moved] = want.splice(from, 1);
          want.splice(from + by, 0, moved ?? '');
          expect(orderedTables(after).map((r) => r.id)).toEqual(want);
        }
      }
    }
  });
});

describe('words for a table', () => {
  it('does not say "Mesa" twice when the label already does', () => {
    expect(S.admin.floor.tableName('5')).toBe('Mesa 5');
    expect(S.admin.floor.tableName('Mesa 5')).toBe('Mesa 5');
    expect(S.admin.floor.tableWhat('mesa 5')).toBe('mesa 5');
    expect(S.admin.floor.tableName('Mesa5')).toBe('Mesa5');
    // A name that only starts with the same letters is not "Mesa".
    expect(S.admin.floor.tableName('Mesanine')).toBe('Mesa Mesanine');
    expect(S.admin.floor.tableName('Mesaña')).toBe('Mesa Mesaña');
    expect(S.admin.floor.tableName('Mesaü')).toBe('Mesa Mesaü');
    expect(S.admin.floor.tableWhat('T1')).toBe('mesa T1');
  });

  it('notes and questions about a table read well for a number and for a name', () => {
    const f = S.admin.floor;
    expect(f.tableAdded('9')).toBe('Mesa “9” agregada.');
    expect(f.tableAdded('Mesa 5')).toBe('“Mesa 5” agregada.');
    expect(f.tableMoved('Mesa 5')).toBe('“Mesa 5” movida.');
    expect(f.archiveTableTitle('T3')).toBe('¿Archivar la mesa “T3”?');
    expect(f.archiveTableTitle('Mesa 5')).toBe('¿Archivar “Mesa 5”?');
    expect(f.labelTaken('Barra 1')).toBe(
      'Ya hay una mesa “Barra 1” en esta sucursal. Usa otro número o nombre.',
    );
  });
});

describe('what the manager types', () => {
  it('a name loses its outer spaces and must hold something', () => {
    expect(checkName('  Terraza ')).toEqual({ ok: true, value: 'Terraza' });
    expect(checkName('   ')).toEqual({ ok: false });
    expect(checkName('')).toEqual({ ok: false });
    expect(checkName('x'.repeat(MAX_NAME))).toEqual({ ok: true, value: 'x'.repeat(MAX_NAME) });
    expect(checkName('x'.repeat(MAX_NAME + 1))).toEqual({ ok: false });
  });

  it('a table label holds at most 20 characters', () => {
    expect(checkLabel(' 12 ')).toEqual({ ok: true, value: '12' });
    expect(checkLabel('y'.repeat(MAX_LABEL))).toEqual({ ok: true, value: 'y'.repeat(MAX_LABEL) });
    expect(checkLabel('y'.repeat(MAX_LABEL + 1))).toEqual({ ok: false });
    expect(checkLabel('')).toEqual({ ok: false });
  });

  it('seats are left empty, or a whole number from 1', () => {
    expect(parseSeats('')).toEqual({ ok: true, value: null });
    expect(parseSeats('  ')).toEqual({ ok: true, value: null });
    expect(parseSeats('4')).toEqual({ ok: true, value: 4 });
    expect(parseSeats(' 12 ')).toEqual({ ok: true, value: 12 });
    for (const bad of ['0', '-2', '2.5', 'cuatro', '1000', '1e2', '٣']) {
      expect(parseSeats(bad)).toEqual({ ok: false });
    }
  });

  it('a label is taken when another table of the place already has it', () => {
    const tables = [table('1', '1'), table('2', '2')];
    expect(labelTaken(tables, '2')).toBe(true);
    expect(labelTaken(tables, '3')).toBe(false);
    // Saving a table with its own label is not a clash.
    expect(labelTaken(tables, '2', '2')).toBe(false);
    expect(labelTaken(tables, '1', '2')).toBe(true);
  });

  it('a new row goes last', () => {
    expect(nextSortOrder([])).toBe(0);
    expect(nextSortOrder([area('a', 'A', 0), area('b', 'B', 4)])).toBe(5);
  });
});

describe('keeping the list as the server last said', () => {
  it('replaces a row by its id, or adds it when new', () => {
    const rows = [area('a', 'A'), area('b', 'B')];
    expect(replaceRow(rows, area('b', 'Barra', 0, 2)).map((r) => r.name)).toEqual(['A', 'Barra']);
    expect(replaceRow(rows, area('c', 'C')).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('drops a row by its id', () => {
    expect(dropRow([area('a', 'A'), area('b', 'B')], 'a').map((r) => r.id)).toEqual(['b']);
  });
});
