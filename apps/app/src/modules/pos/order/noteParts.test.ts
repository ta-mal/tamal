import { describe, expect, it } from 'vitest';
import { NOTE_MAX, normalizeNote, toggleNote } from './noteParts';
import { remakeInput } from './RemakeSheet';

describe('a note typed after a quick note (#1796)', () => {
  it('chip then typed text: typing continues after a separator', () => {
    const afterChip = toggleNote('', 'Sin cebolla');
    expect(normalizeNote(`${afterChip}término medio`)).toBe('Sin cebolla, término medio');
  });

  it('typed text then chip: the chip is joined with a separator', () => {
    expect(normalizeNote(toggleNote('término medio', 'Sin cebolla'))).toBe(
      'término medio, Sin cebolla',
    );
  });

  it('chip then chip still joins with one separator', () => {
    const both = toggleNote(toggleNote('', 'Sin cebolla'), 'Bien dorado');
    expect(normalizeNote(both)).toBe('Sin cebolla, Bien dorado');
  });

  it('a chip then typed text then a second chip keeps all three in order', () => {
    const typed = `${toggleNote('', 'Sin cebolla')}término medio`;
    expect(normalizeNote(toggleNote(typed, 'Empacar'))).toBe('Sin cebolla, término medio, Empacar');
  });

  it('a chip tapped off takes only itself away', () => {
    const note = `${toggleNote('', 'Sin cebolla')}término medio`;
    expect(normalizeNote(toggleNote(note, 'Sin cebolla'))).toBe('término medio');
  });

  it('a chip alone leaves the separator for typing, and saves without it', () => {
    expect(toggleNote('', 'Sin cebolla')).toBe('Sin cebolla, ');
    expect(normalizeNote('Sin cebolla, ')).toBe('Sin cebolla');
  });
});

describe('normalizeNote (#1796)', () => {
  it('trims, collapses repeated separators and drops a dangling one', () => {
    expect(normalizeNote('  Sin cebolla ,, ,término medio,, ')).toBe('Sin cebolla, término medio');
    expect(normalizeNote('Sin cebolla,término')).toBe('Sin cebolla, término');
    expect(normalizeNote(', ')).toBe('');
    expect(normalizeNote('   ')).toBe('');
  });

  it('never ends with a separator after the length limit cuts it', () => {
    const long = `${'a'.repeat(NOTE_MAX - 2)}, bbbb`;
    expect(normalizeNote(long).endsWith(',')).toBe(false);
    expect(normalizeNote(long).length).toBeLessThanOrEqual(NOTE_MAX);
  });

  it('the remake sheet sends the normalised note', () => {
    expect(remakeInput('Sin cebolla,, término medio, ', null).note).toBe(
      'Sin cebolla, término medio',
    );
    expect(remakeInput(', ', 'cliente').note).toBeNull();
  });
});
