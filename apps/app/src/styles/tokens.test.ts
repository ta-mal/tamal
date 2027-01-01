import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

/** The first `--name: value;` in tokens.css. */
function token(name: string): string {
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(css);
  if (!m?.[1]) throw new Error(`token --${name} missing`);
  // Resolve var(--x) so the test reads the colours really used.
  return m[1].trim().replace(/var\(--([\w-]+)\)/g, (_, ref: string) => token(ref));
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
describe('contrast of the redesign (WCAG AA)', () => {
  // [text, what it sits on]
  it.each([
    ['foreground', 'background'],
    ['foreground', 'secondary'],
    ['muted-foreground', 'background'],
    ['muted-foreground', 'secondary'],
    ['primary', 'background'],
    ['primary-foreground', 'primary'],
    ['primary-foreground', 'primary-hover'],
    ['primary-foreground', 'destructive'],
    ['selected-foreground', 'selected'],
    ['accent-foreground', 'accent'],
    ['primary', 'accent'],
    ['success', 'success-soft'],
    ['success-strong', 'success-soft'],
    ['maize-foreground', 'maize'],
    ['warning-foreground', 'warning-soft'],
    ['loss', 'loss-soft'],
    ['destructive', 'destructive-soft'],
    ['sales-foreground', 'background'],
    ['tickets', 'card'],
    ['average', 'card'],
    ['muted-foreground', 'block-tickets'],
    ['muted-foreground', 'block-average'],
    ['sidebar-foreground', 'sidebar'],
    ['sidebar-muted', 'sidebar'],
    ['sidebar-foreground', 'sidebar-hover'],
    ['primary-foreground', 'sidebar-accent'],
    ['primary-foreground', 'hero'],
    ['loss-on-green', 'hero'],
    ['foreground', 'profit-soft'],
    ['muted-foreground', 'block-profit'],
    ['muted-foreground', 'block-sales'],
    ['muted-foreground', 'block-costs'],
    ['muted-foreground', 'block-margin'],
    ['muted-foreground', 'loss-soft'],
    ['foreground', 'palette-naranja'],
    ['foreground', 'palette-lila'],
    ['foreground', 'palette-celeste'],
    ['foreground', 'palette-rosa'],
    ['foreground', 'palette-amarillo'],
    ['foreground', 'palette-azul'],
    ['foreground', 'palette-lima'],
    ['foreground', 'palette-arena'],
    ['foreground', 'palette-durazno'],
    ['foreground', 'palette-gris'],
  ])('%s reads on %s (4.5:1)', (text, surface) => {
    expect(contrast(token(text), token(surface))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['input', 'card'],
    ['input', 'background'],
    ['ring', 'background'],
    ['focus-on-dark', 'sidebar'],
    ['focus-on-dark', 'sidebar-accent'],
    ['sales', 'card'],
    ['profit', 'card'],
  ])('%s is seen on %s (3:1)', (mark, surface) => {
    expect(contrast(token(mark), token(surface))).toBeGreaterThanOrEqual(3);
  });
});
