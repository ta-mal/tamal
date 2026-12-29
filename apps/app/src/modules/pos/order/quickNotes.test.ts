import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { toggleNote } from './noteParts';
import { quickNotesOf } from './quickNotes';

describe('"Porción de niño" among the starter notes (#1883)', () => {
  it('is a chip of a location that set no notes of its own', () => {
    expect(quickNotesOf([], S.pos.item.quickNotes)).toContain('Porción de niño');
  });

  it('is a note only: one tap puts it on the dish note', () => {
    expect(toggleNote('', 'Porción de niño')).toBe('Porción de niño, ');
  });

  it('the location’s own list still wins', () => {
    expect(quickNotesOf(['Sin sal'], S.pos.item.quickNotes)).toEqual(['Sin sal']);
  });
});

describe('quickNotesOf (#1201)', () => {
  const starters = ['Sin cebolla', 'Empacar'];

  it('shows the location’s own notes, in its order', () => {
    expect(quickNotesOf(['Bien dorado', 'Sin sal'], starters)).toEqual(['Bien dorado', 'Sin sal']);
  });

  it('shows the starter list when the location has none', () => {
    expect(quickNotesOf([], starters)).toEqual(starters);
  });
});
