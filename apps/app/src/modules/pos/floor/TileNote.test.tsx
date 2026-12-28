import type { Order } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TileNote } from './TileNote';

/** #1883 "Nota de mesa": the Mesas tile shows the table's note as one short line with an icon. */
const bill = (note: string | null) => ({ note }) as unknown as Order;

describe('the table note on the Mesas tile (#1883)', () => {
  it('shows the note with its icon, the whole note as its tip', () => {
    const markup = renderToStaticMarkup(<TileNote orders={[bill('Silla para bebé')]} />);
    expect(markup).toContain('data-testid="tile-note"');
    expect(markup).toContain('Silla para bebé');
    expect(markup).toContain('<svg');
    expect(markup).toContain('title="Nota de mesa: Silla para bebé"');
  });

  it('shows nothing when no bill of the table has a note', () => {
    expect(renderToStaticMarkup(<TileNote orders={[bill(null), bill('  ')]} />)).toBe('');
  });

  it('a table with two bills shows each note once', () => {
    const markup = renderToStaticMarkup(
      <TileNote orders={[bill('Cumpleaños'), bill('Prisa'), bill('Cumpleaños')]} />,
    );
    expect(markup).toContain('Cumpleaños · Prisa');
  });
});
