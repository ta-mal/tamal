import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { S } from '../strings';
import { ChipWords } from './ChipWords';

const text = (html: string) => html.replace(/<[^>]*>/g, '');

describe('ChipWords (TM-1590)', () => {
  it('reads as the whole string, with the part after " · " in its own span', () => {
    const html = renderToStaticMarkup(<ChipWords text={S.sync.offline} />);
    expect(text(html)).toBe(S.sync.offline);
    expect(html).toContain('<span class="chip-tail"> · se guarda aquí</span>');
  });

  it('the late chip splits the same way', () => {
    const html = renderToStaticMarkup(<ChipWords text={S.sync.unsentLate} />);
    expect(text(html)).toBe(S.sync.unsentLate);
    expect(html).toContain('<span class="chip-tail"> · avisa al gerente</span>');
  });

  it('words with no " · " are left alone', () => {
    expect(renderToStaticMarkup(<ChipWords text="Al día" />)).toBe('Al día');
  });
});
