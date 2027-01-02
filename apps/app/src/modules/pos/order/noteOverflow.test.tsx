import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TABLE_NOTE_MAX } from '../../../local/tableNote';
import { NoteField } from './NoteField';
import { countShown, NOTE_COUNT_FROM, NOTE_MAX, moveOverflow, typeNote } from './noteParts';

/** TM-2271 "nota-contador" (ERMO's choice): a dish note that is full never stops silently. */

describe('the counter of a dish note (TM-2271)', () => {
  it('shows from 60 characters as "72/80", and nothing before', () => {
    expect(NOTE_COUNT_FROM).toBe(60);
    expect(countShown('a'.repeat(59))).toBeNull();
    expect(countShown('a'.repeat(60))).toBe('60/80');
    expect(countShown('a'.repeat(72))).toBe('72/80');
    expect(countShown('a'.repeat(80))).toBe('80/80');
  });

  it('the field renders the counter only once the note is near its limit', () => {
    const html = (note: string) =>
      renderToStaticMarkup(
        <NoteField
          id="n"
          note={note}
          onNote={() => undefined}
          spill=""
          onSpill={() => undefined}
          link={null}
        />,
      );
    expect(html('a'.repeat(59))).not.toContain('/80');
    expect(html('a'.repeat(72))).toContain('72/80');
  });
});

describe('typing past 80 characters (TM-2271)', () => {
  it('up to 80 characters nothing overflows', () => {
    expect(typeNote('a'.repeat(80), '', true)).toEqual({ note: 'a'.repeat(80), spill: '' });
  });

  it('the 81st character typed at the end is kept as the overflow, never dropped', () => {
    const typed = typeNote(`${'a'.repeat(80)}b`, '', true);
    expect(typed.note).toBe('a'.repeat(80));
    expect(typed.spill).toBe('b');
  });

  it('more typing at the end goes after what already overflowed', () => {
    const first = typeNote(`${'a'.repeat(80)}b`, '', true);
    const second = typeNote(`${first.note}c`, first.spill, true);
    expect(second.spill).toBe('bc');
  });

  it('a character typed in the middle of a full note pushes out the last one, which comes first', () => {
    const first = typeNote(`${'a'.repeat(80)}b`, '', true);
    const inMiddle = `x${first.note}`;
    const second = typeNote(inMiddle, first.spill, false);
    expect(second.note).toBe(`x${'a'.repeat(79)}`);
    expect(second.spill).toBe('ab');
  });

  it('a long paste keeps the first 80 characters and all of the rest', () => {
    const text = `${'a'.repeat(80)}${'z'.repeat(106)}`;
    const typed = typeNote(text, '', true);
    expect(typed.note).toHaveLength(NOTE_MAX);
    expect(typed.spill).toBe('z'.repeat(106));
    expect(typed.note + typed.spill).toBe(text);
  });

  it('a paste into a short note counts the whole note', () => {
    const typed = typeNote(`Sin hielo, ${'q'.repeat(150)}`, '', true);
    expect(typed.note).toBe(`Sin hielo, ${'q'.repeat(69)}`);
    expect(typed.spill).toBe('q'.repeat(81));
  });

  it('a space typed after the 80th character is nothing to move', () => {
    expect(typeNote(`${'a'.repeat(80)} `, '', true)).toEqual({
      note: 'a'.repeat(80),
      spill: '',
    });
  });

  it('never splits an emoji in two', () => {
    const typed = typeNote(`${'a'.repeat(79)}😀b`, '', true);
    expect(typed.note).toBe('a'.repeat(79));
    expect(typed.spill).toBe('😀b');
  });
});

describe('moving the overflow to the table note (TM-2271)', () => {
  it('no table note yet: the overflow becomes it', () => {
    expect(moveOverflow(null, ' traerla con los tacos')).toBe('traerla con los tacos');
  });

  it('appends after what the table note already says, keeping it whole', () => {
    expect(moveOverflow('Silla para bebé, Cumpleaños', 'no usar popote')).toBe(
      'Silla para bebé, Cumpleaños, no usar popote',
    );
  });

  it('fits exactly at the 500 limit, and refuses one character more (null, nothing lost)', () => {
    const room = TABLE_NOTE_MAX - 'Prisa, '.length;
    expect(moveOverflow('Prisa', 'x'.repeat(room))).toHaveLength(TABLE_NOTE_MAX);
    expect(moveOverflow('Prisa', 'x'.repeat(room + 1))).toBeNull();
  });
});
