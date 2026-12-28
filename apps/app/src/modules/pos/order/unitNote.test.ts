import { describe, expect, it } from 'vitest';
import { toggleNote } from './noteParts';
import { countChoices, quickPartOf, unitNote, unitsOf, withoutCounted } from './unitNote';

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
