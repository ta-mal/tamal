import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GrowBar } from './GrowBar';

// The growing itself is in e2e/sliding-ui.spec.ts; here, what needs no browser.
const part = { id: 'a', value: 30, color: 'red' };

describe('GrowBar', () => {
  it('starts empty and is skipped by a screen reader when the words are beside it', () => {
    const html = renderToStaticMarkup(<GrowBar parts={[part]} max={60} />);
    expect(html).toContain('width:0%');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('grow-bar-mark');
  });

  it('says its label', () => {
    const html = renderToStaticMarkup(<GrowBar parts={[part]} max={60} label="3 de 6 kg" />);
    expect(html).toContain('role="img" aria-label="3 de 6 kg"');
  });

  it('puts the mark at its value, inside the bar, whatever the maximum is', () => {
    const at = (mark: number, max: number) =>
      /grow-bar-mark" style="left:([^"]*)"/.exec(
        renderToStaticMarkup(<GrowBar parts={[part]} max={max} mark={mark} />),
      )?.[1];
    expect(at(15, 60)).toBe('25%');
    expect(at(90, 60)).toBe('100%');
    expect(at(-5, 60)).toBe('0%');
    expect(at(5, 0)).toBe('0%');
  });
});
