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

  it('keeps the old header when no name is known', () => {
    const html = renderToStaticMarkup(
      <RoundHead time="14:51" who={null} count={2} onRepeat={() => undefined} />,
    );
    expect(text(html)).toContain('Ronda de 14:51 · 2 artículos');
  });
});
