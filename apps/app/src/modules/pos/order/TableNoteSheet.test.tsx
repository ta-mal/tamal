import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TableNoteSheet } from './TableNoteSheet';
import { heldNoteToSave } from './useTableNote';

/** #1883 "Nota de mesa": the sheet of a table's note (proposed, recommended default). */
const html = (note: string | null) =>
  renderToStaticMarkup(
    <TableNoteSheet note={note} onSave={() => undefined} onClose={() => undefined} />,
  );

describe('the table note sheet (#1883)', () => {
  it('says who sees it, offers the quick chips and a text field', () => {
    const markup = html(null);
    expect(markup).toContain('Nota de la mesa');
    expect(markup).toContain('La ven los meseros en Mesas y la cocina en la comanda.');
    for (const chip of ['Silla para bebé', 'Cumpleaños', 'Prisa']) expect(markup).toContain(chip);
    expect(markup).toContain('placeholder="Otra indicación"');
    expect(markup).toContain('Guardar');
    expect(markup).not.toContain('Quitar nota');
  });

  it('a chip already in the note shows pressed, and the note can be taken off', () => {
    const markup = html('Silla para bebé');
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Silla para bebé</u);
    expect(markup).toMatch(/aria-pressed="false"[^>]*>Cumpleaños</u);
    expect(markup).toContain('Quitar nota');
    expect(markup).toContain('value="Silla para bebé"');
  });
});

describe('heldNoteToSave (#1883)', () => {
  const open = { status: 'open', table_id: 'T1' } as const;

  it('saves a note said before the first dish opened the order', () => {
    expect(heldNoteToSave('Prisa', { ...open, note: null })).toBe('Prisa');
  });

  it('saves nothing when nothing was said, the order has it, or cannot take it', () => {
    expect(heldNoteToSave(undefined, { ...open, note: null })).toBeUndefined();
    expect(heldNoteToSave('Prisa', { ...open, note: 'Prisa' })).toBeUndefined();
    expect(heldNoteToSave('Prisa', { status: 'open', table_id: null, note: null })).toBeUndefined();
    expect(heldNoteToSave('Prisa', { ...open, status: 'closed', note: null })).toBeUndefined();
  });

  it('never overwrites or clears a note another tablet set first', () => {
    expect(heldNoteToSave('Prisa', { ...open, note: 'Cumpleaños' })).toBeUndefined();
    expect(heldNoteToSave(null, { ...open, note: 'Cumpleaños' })).toBeUndefined();
    expect(heldNoteToSave(null, { ...open, note: null })).toBeUndefined();
  });
});
