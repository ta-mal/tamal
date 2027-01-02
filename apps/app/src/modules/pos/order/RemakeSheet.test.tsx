import type { OrderLine, Station } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { toggleNote } from './noteParts';
import { RemakeSheet, remakeInput } from './RemakeSheet';
import { remakeToast } from './remakeStation';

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

  // #1831: Rehacer never changes the price; a change of extras goes to "Cambiar extras".
  it('points to "Cambiar extras" when the dish has extras to change', () => {
    const markup = renderToStaticMarkup(
      <RemakeSheet
        line={{ id: 'l1', name: 'Alambre de res' } as OrderLine}
        quickNotes={[]}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
        onChangeExtras={() => undefined}
      />,
    );
    expect(markup).toContain('¿Quitó o agregó un extra? Usa Cambiar extras: el precio sí cambia.');
    expect(markup).toContain('>Cambiar extras</button>');
    expect(html()).not.toContain('Cambiar extras');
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

  // #1757 (waiter loop r36): the sheet and the toast named "cocina" for a part made at the bar.
  it('a drink made at Barra says Barra, never cocina, in the sheet and the toast', () => {
    const drink = { id: 'l4', name: 'Agua de jamaica', station_id: 'b' } as OrderLine;
    const markup = sheet(drink);
    expect(markup).toContain('Se manda otra vez a Barra. El precio no cambia.');
    expect(markup).toContain('Enviar a Barra');
    expect(markup).not.toContain('cocina');
    expect(remakeToast(drink, {}, STATIONS)).toBe('Rehacer enviado a Barra.');
    expect(remakeToast(combo, { stationId: 'b' }, STATIONS)).toBe('Rehacer enviado a Barra.');
    // The kitchen keeps its words, and so does a tablet that does not know the station.
    expect(remakeToast(combo, {}, STATIONS)).toBe('Rehacer enviado a cocina.');
    expect(remakeToast(drink, {}, [])).toBe('Rehacer enviado a cocina.');
  });

  it('remaking the drink hands over Barra', () => {
    expect(remakeInput('Sin hielo', null, 'b')).toEqual({
      note: 'Sin hielo',
      reasonCode: null,
      stationId: 'b',
    });
  });
});
