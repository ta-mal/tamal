import type { MenuCategory } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  canMove,
  canMoveFirst,
  dishCounts,
  moveCategory,
  moveToFirst,
  newCategoryOrder,
  orderedCategories,
  undoMoves,
} from './categories';

const cat = (id: string, name: string, sort_order = 0): MenuCategory => ({
  id,
  name,
  sort_order,
  is_active: true,
  version: 1,
});

describe('the order of the categories', () => {
  it("is the tablet's: number, then name, then id", () => {
    const rows = [cat('c', 'Bebidas', 2), cat('b', 'Tacos', 1), cat('a', 'Antojos', 2)];
    expect(orderedCategories(rows).map((r) => r.name)).toEqual(['Tacos', 'Antojos', 'Bebidas']);
  });
});

describe('putting a category first', () => {
  const rows = [cat('t', 'Tacos', 1), cat('e', 'Especialidades', 2), cat('b', 'Bebidas', 3)];

  it('numbers every row by its place and lists only the rows whose number changes', () => {
    // Tacos and Especialidades already hold 1 and 2: one write puts Bebidas first
    expect(moveToFirst(rows, 'b')).toEqual([{ id: 'b', sort_order: 0 }]);
    const tight = [cat('t', 'Tacos', 0), cat('e', 'Especialidades', 1), cat('b', 'Bebidas', 2)];
    expect(moveToFirst(tight, 'b')).toEqual([
      { id: 'b', sort_order: 0 },
      { id: 't', sort_order: 1 },
      { id: 'e', sort_order: 2 },
    ]);
  });

  it('sends nothing for the first one or an unknown one', () => {
    expect(moveToFirst(rows, 't')).toEqual([]);
    expect(moveToFirst(rows, 'zzz')).toEqual([]);
  });

  it('splits categories that share a number, so they can be moved', () => {
    const tied = orderedCategories([cat('x', 'Postres'), cat('y', 'Bebidas'), cat('z', 'Tacos')]);
    expect(tied.map((r) => r.id)).toEqual(['y', 'x', 'z']);
    // z keeps 0 and goes first; the two it jumped over take 1 and 2
    expect(moveToFirst(tied, 'z')).toEqual([
      { id: 'y', sort_order: 1 },
      { id: 'x', sort_order: 2 },
    ]);
  });
});

describe('one place up or down', () => {
  it('trades two neighbours', () => {
    const rows = [cat('t', 'Tacos', 1), cat('b', 'Bebidas', 2)];
    expect(moveCategory(rows, 'b', -1)).toEqual([
      { id: 'b', sort_order: 1 },
      { id: 't', sort_order: 2 },
    ]);
    expect(moveCategory(rows, 'b', 1)).toEqual([]);
  });
});

describe('a hidden neighbour', () => {
  const hid = (id: string, name: string, sort_order: number): MenuCategory => ({
    ...cat(id, name, sort_order),
    is_active: false,
  });
  const rows = [cat('t', 'Tacos', 1), hid('h', 'Antojos', 2), cat('b', 'Bebidas', 3)];

  it('is skipped: the move changes what the tablet shows', () => {
    // Bebidas up: past the hidden Antojos, so Tacos and Bebidas trade
    expect(moveCategory(rows, 'b', -1)).toEqual([
      { id: 'b', sort_order: 1 },
      { id: 't', sort_order: 3 },
    ]);
    expect(moveCategory(rows, 't', 1)).toEqual([
      { id: 't', sort_order: 3 },
      { id: 'b', sort_order: 1 },
    ]);
  });

  it('leaves nothing to do at the end of what the tablet shows', () => {
    expect(moveCategory(rows, 't', -1)).toEqual([]);
    expect(moveCategory(rows, 'b', 1)).toEqual([]);
    expect(canMove(rows, 'b', 1)).toBe(false);
    expect(canMove(rows, 'b', -1)).toBe(true);
  });

  it('does not stop "Poner primero" from reaching the first shown one', () => {
    const more = [hid('h', 'Antojos', 0), cat('t', 'Tacos', 1), cat('b', 'Bebidas', 2)];
    // Tacos keeps 1; Bebidas takes 0 (the hidden one's number is no tab, so it may share it)
    expect(moveToFirst(more, 'b')).toEqual([{ id: 'b', sort_order: 0 }]);
    expect(canMoveFirst(more, 'b')).toBe(true);
    expect(canMoveFirst(more, 't')).toBe(false);
    expect(canMoveFirst(more, 'h')).toBe(false);
  });
});

describe('undoing a move', () => {
  it('puts every changed row back on the number it had', () => {
    const rows = [cat('t', 'Tacos', 1), cat('b', 'Bebidas', 2)];
    const moves = moveCategory(rows, 'b', -1);
    expect(undoMoves(rows, moves)).toEqual([
      { id: 'b', sort_order: 2 },
      { id: 't', sort_order: 1 },
    ]);
  });
});

describe('a new category', () => {
  it('goes last: one after the highest number, hidden ones included', () => {
    expect(newCategoryOrder([])).toBe(0);
    expect(
      newCategoryOrder([cat('t', 'Tacos', 1), { ...cat('h', 'X', 4), is_active: false }]),
    ).toBe(5);
  });
});

describe('the dishes a category holds', () => {
  it('counts the active ones only', () => {
    const items = [
      { category_id: 'a' },
      { category_id: 'a', is_active: true },
      { category_id: 'a', is_active: false },
      { category_id: 'b', is_active: false },
    ];
    expect(dishCounts(items).get('a')).toBe(2);
    expect(dishCounts(items).get('b')).toBeUndefined();
  });
});
