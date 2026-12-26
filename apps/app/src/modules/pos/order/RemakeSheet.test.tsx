import type { OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { toggleNote } from './noteParts';
import { RemakeSheet, remakeInput } from './RemakeSheet';

const html = () =>
  renderToStaticMarkup(
    <RemakeSheet
      line={{ id: 'l1', name: 'Gringa de pastor' } as OrderLine}
      quickNotes={['Sin cebolla', 'Bien dorado']}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the remake sheet (#1597)', () => {
  it('says what it does, in the design words', () => {
    const markup = html();
    expect(markup).toContain('Rehacer Gringa de pastor');
    expect(markup).toContain('Se manda otra vez a cocina. El precio no cambia.');
    expect(markup).toContain('Enviar a cocina');
  });

  it('offers the quick notes and the three quick reasons, and no PIN', () => {
    const markup = html();
    expect(markup).toContain('Sin cebolla');
    expect(markup).toContain('Bien dorado');
    expect(markup).toContain('¿Por qué? (opcional)');
    expect(markup).toContain('Lo pidió el cliente');
    expect(markup).toContain('Salió mal');
    expect(markup).toContain('Se cayó');
    expect(markup).not.toContain('PIN');
  });

  it('a chip then "Enviar a cocina" hands over the note "Sin cebolla"', () => {
    expect(remakeInput(toggleNote('', 'Sin cebolla'), null)).toEqual({
      note: 'Sin cebolla',
      reasonCode: null,
    });
  });

  it('sends with no change at all, and keeps the reason chosen', () => {
    expect(remakeInput('  ', 'cliente')).toEqual({ note: null, reasonCode: 'cliente' });
  });
});
