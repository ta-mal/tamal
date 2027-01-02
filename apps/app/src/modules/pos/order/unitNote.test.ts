import { describe, expect, it } from 'vitest';
import { toggleNote } from './noteParts';
import {
  canNarrow,
  countChoices,
  narrowCounts,
  narrowNote,
  quickPartOf,
  unitNote,
  unitsOf,
  wholeQuick,
  withoutCounted,
} from './unitNote';

describe('notes for some of the units (#1865)', () => {
  it('an "orden de 3" is 3 units, a plain dish is its quantity', () => {
    expect(unitsOf('Tacos al pastor (orden de 3)', 1)).toBe(3);
    expect(unitsOf('Tacos al pastor (orden de 3)', 2)).toBe(6);
    expect(unitsOf('Gringa', 1)).toBe(1);
    expect(unitsOf('Cerveza', 4)).toBe(4);
  });

  it('the row has one number per unit, the last being "todos"', () => {
    expect(countChoices(1)).toEqual([1]);
    expect(countChoices(3)).toEqual([1, 2, 3]);
    expect(countChoices(40)).toHaveLength(12);
  });

  it('2 of 3 reads "2 sin cebolla"; all keeps the plain note', () => {
    expect(unitNote('Sin cebolla', 2, 3)).toBe('2 sin cebolla');
    expect(unitNote('Sin cebolla', 3, 3)).toBe('Sin cebolla');
  });

  it('finds the part again to take it off, for all or for some', () => {
    expect(quickPartOf('2 sin cebolla, Bien dorado', 'Sin cebolla')).toBe('2 sin cebolla');
    expect(quickPartOf('Sin cebolla', 'Sin cebolla')).toBe('Sin cebolla');
    expect(quickPartOf('2 sin salsa', 'Sin cebolla')).toBeUndefined();
  });

  it('drops counted quick notes when the quantity changes, and keeps the rest', () => {
    expect(withoutCounted('2 sin cebolla, Bien dorado, 1 término medio', ['Sin cebolla'])).toBe(
      'Bien dorado, 1 término medio',
    );
  });

  it('leaves a note with nothing counted exactly as it is, trailing separator included', () => {
    expect(withoutCounted('Bien dorado, ', ['Sin cebolla'])).toBe('Bien dorado, ');
    expect(withoutCounted('2 cervezas', ['Sin cebolla'])).toBe('2 cervezas');
  });

  it('joins with the other notes like any chip', () => {
    expect(toggleNote('Bien dorado', unitNote('Sin cebolla', 2, 3))).toBe(
      'Bien dorado, 2 sin cebolla, ',
    );
  });
});

describe('narrowing a note that is for all the units (TM-2317)', () => {
  it('the notice offers "Solo 2" and "Solo 1" on an orden de 3', () => {
    expect(narrowCounts(3)).toEqual([2, 1]);
    expect(narrowCounts(2)).toEqual([1]);
    expect(narrowCounts(1)).toEqual([]);
    expect(narrowCounts(6)).toEqual([5, 1]);
  });

  it('finds the quick note that is for all the units, and none that is counted', () => {
    const quick = ['Sin cebolla', 'Sin cilantro'];
    expect(wholeQuick('Sin cebolla', quick)).toBe('Sin cebolla');
    expect(wholeQuick('Bien dorado, Sin cilantro', quick)).toBe('Sin cilantro');
    expect(wholeQuick('2 sin cebolla', quick)).toBeUndefined();
    expect(wholeQuick(null, quick)).toBeUndefined();
  });

  it('never takes the note past 80 characters: it stays whole and the notice is not offered', () => {
    const long = `${'a'.repeat(67)}, Sin cebolla`; // 80 characters
    expect(long).toHaveLength(80);
    expect(narrowNote(long, 'Sin cebolla', 2, 3)).toBe(long);
    expect(canNarrow(long, 'Sin cebolla', 3)).toBe(false);
    expect(canNarrow('Sin cebolla', 'Sin cebolla', 3)).toBe(true);
  });

  it('rewrites that part to "2 sin cebolla" and keeps the rest in its place', () => {
    expect(narrowNote('Sin cebolla', 'Sin cebolla', 2, 3)).toBe('2 sin cebolla');
    expect(narrowNote('Bien dorado, Sin cebolla', 'Sin cebolla', 1, 3)).toBe(
      'Bien dorado, 1 sin cebolla',
    );
  });
});
