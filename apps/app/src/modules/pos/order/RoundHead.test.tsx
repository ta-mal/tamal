import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RoundHead } from './RoundHead';

const text = (html: string): string => html.replace(/<[^>]*>/g, '');

describe('RoundHead (TM-1935)', () => {
  it('says who rang a round of one person', () => {
    const html = renderToStaticMarkup(
      <RoundHead time="14:51" who="Ana" count={2} onRepeat={() => undefined} />,
    );
    expect(text(html)).toContain('Ronda de 14:51 · Ana · 2 artículos');
  });

  it('says both names when two people rang lines of one round', () => {
    const html = renderToStaticMarkup(
      <RoundHead time="14:51" who="Ana y Beto" count={2} onRepeat={() => undefined} />,
    );
    expect(text(html)).toContain('Ronda de 14:51 · Ana y Beto · 2 artículos');
  });

  it('TM-2272: a ⋯ menu copies the round’s ticket, one row per station when there are two', () => {
    const copies = [
      { stationId: 'c', stationName: 'Cocina', sentEventId: 'e1' },
      { stationId: 'b', stationName: 'Barra', sentEventId: 'e2' },
    ];
    const one = renderToStaticMarkup(
      <RoundHead
        time="14:51"
        count={2}
        onRepeat={() => undefined}
        copies={copies.slice(0, 1)}
        onReprint={() => undefined}
      />,
    );
    expect(text(one)).toContain('Reimprimir comanda');
    expect(text(one)).not.toContain('Reimprimir comanda ·');
    const two = renderToStaticMarkup(
      <RoundHead
        time="14:51"
        count={2}
        onRepeat={() => undefined}
        copies={copies}
        onReprint={() => undefined}
      />,
    );
    expect(text(two)).toContain('Reimprimir comanda · Cocina');
    expect(text(two)).toContain('Reimprimir comanda · Barra');
    const none = renderToStaticMarkup(
      <RoundHead time="14:51" count={2} onRepeat={() => undefined} />,
    );
    expect(none).not.toContain('round-menu');
  });

  it('keeps the old header when no name is known', () => {
    const html = renderToStaticMarkup(
      <RoundHead time="14:51" who={null} count={2} onRepeat={() => undefined} />,
    );
    expect(text(html)).toContain('Ronda de 14:51 · 2 artículos');
  });
});
