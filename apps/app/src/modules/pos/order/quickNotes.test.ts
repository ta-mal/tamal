import { describe, expect, it } from 'vitest';
import { quickNotesOf } from './quickNotes';

describe('quickNotesOf (#1201)', () => {
  const starters = ['Sin cebolla', 'Empacar'];

  it('shows the location’s own notes, in its order', () => {
    expect(quickNotesOf(['Bien dorado', 'Sin sal'], starters)).toEqual(['Bien dorado', 'Sin sal']);
  });

  it('shows the starter list when the location has none', () => {
    expect(quickNotesOf([], starters)).toEqual(starters);
  });
});
