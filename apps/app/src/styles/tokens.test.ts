import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

/** The first `--name: value;` in tokens.css. */
function token(name: string): string {
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(css);
  if (!m?.[1]) throw new Error(`token --${name} missing`);
  return m[1].trim();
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
const hexes = (value: string) =>
  (value.match(/#[0-9a-fA-F]{6}\b/g) ?? []).map((h) => h.toUpperCase());

describe('Forest Glaze contrast (WCAG AA, 4.5:1)', () => {
  it('white text passes on both ends of the primary button gradient', () => {
    const stops = hexes(token('btn-primary'));
    expect(stops).toEqual(['#047857', '#065F46']);
    for (const stop of stops) {
      expect(contrast(token('primary-foreground'), stop)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('rail text passes on the dark shell stops it sits over', () => {
    // #CFEFE0 on the lightest stop #0B7A5B is only 4.32:1, so rail text must sit over the dark
    // part of the shell gradient (shell-from and shell-mid), never over shell-to.
    for (const stop of [token('shell-from'), token('shell-mid')]) {
      expect(contrast(token('sidebar-foreground'), stop)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('uses the same radii as DESIGN.md', () => {
    expect([
      token('radius-xs'),
      token('radius-sm'),
      token('radius-md'),
      token('radius'),
      token('radius-panel'),
    ]).toEqual(['8px', '12px', '14px', '18px', '20px']);
  });
});
