import type { OrderLine, Station } from '@tamal/api-client';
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

// #1725 (proposed, recommended default "combo-por-estacion"): a combo whose drink goes to Barra.
describe('the remake sheet of a combo with a part at Barra (#1725)', () => {
  const STATIONS = [
    { id: 'c', name: 'Cocina', kind: 'kitchen' },
    { id: 'b', name: 'Barra', kind: 'bar' },
  ] as Station[];
  const combo = {
    id: 'l2',
    name: 'Menú infantil',
    station_id: 'c',
    modifiers: [
      { name: 'Mini quesadilla', station_id: null },
      { name: 'Agua de jamaica', station_id: 'b' },
    ],
  } as unknown as OrderLine;
  const sheet = (line: OrderLine) =>
    renderToStaticMarkup(
      <RemakeSheet
        line={line}
        quickNotes={[]}
        stations={STATIONS}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );

  it('asks which part, the dish’s own chosen, and still sends to the kitchen by default', () => {
    const markup = sheet(combo);
    expect(markup).toContain('¿Qué se rehace?');
    expect(markup).toContain('Mini quesadilla · Cocina');
    expect(markup).toContain('Agua de jamaica · Barra');
    expect(markup).toMatch(/aria-checked="true"[^>]*>Mini quesadilla · Cocina/);
    expect(markup).toContain('Enviar a cocina');
  });

  it('a dish with no other part asks nothing', () => {
    expect(sheet({ id: 'l3', name: 'Taco', station_id: 'c' } as OrderLine)).not.toContain(
      '¿Qué se rehace?',
    );
  });

  it('remaking the drink hands over Barra', () => {
    expect(remakeInput('Sin hielo', null, 'b')).toEqual({
      note: 'Sin hielo',
      reasonCode: null,
      stationId: 'b',
    });
  });
});
