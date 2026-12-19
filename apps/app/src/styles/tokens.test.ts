import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

/** The first `--name: value;` in tokens.css. */
function token(name: string): string {
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(css);
  if (!m?.[1]) throw new Error(`token --${name} missing`);
  // Resolve var(--x) so the test reads the colours the gradients really use.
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

  it('the shell gradient is built from the three shell stops', () => {
    expect(hexes(token('shell'))).toEqual(
      [token('shell-from'), token('shell-mid'), token('shell-to')].map((h) => h.toUpperCase()),
    );
  });

  it('text on the lock screen and the tab bar passes on the darkest and lightest stop it sits on', () => {
    // Picked person on the lock screen: white (name and role) on the primary fill.
    expect(contrast(token('primary-foreground'), token('primary'))).toBeGreaterThanOrEqual(4.5);
    // Tab bar labels sit over shell-from (bottom) to shell-mid (top).
    for (const stop of [token('shell-from'), token('shell-mid')]) {
      expect(contrast(token('sidebar-foreground'), stop)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('rail text passes on the dark shell stops it sits over', () => {
    // #CFEFE0 on the lightest stop #0B7A5B is only 4.32:1, so rail text must sit over the dark
    // part of the shell gradient (shell-from and shell-mid), never over shell-to.
    for (const stop of [token('shell-from'), token('shell-mid')]) {
      expect(contrast(token('sidebar-foreground'), stop)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('rail group headings (muted on-shell tone) pass on the dark shell stops', () => {
    // Worst real backgrounds: the lime glow over shell-from (30% alpha, top-left) and shell-to.
    const limed = (base: string) => {
      const mix = (i: number) => {
        const f = parseInt(base.slice(1 + i * 2, 3 + i * 2), 16);
        const l = parseInt(token('lime').slice(1 + i * 2, 3 + i * 2), 16);
        return Math.round(f * 0.7 + l * 0.3)
          .toString(16)
          .padStart(2, '0');
      };
      return `#${mix(0)}${mix(1)}${mix(2)}`;
    };
    // The rail sits at the left edge, where the 165deg gradient only reaches about 75-85% of the
    // way to shell-to at the bottom (never shell-to itself, which #BFE9D5 cannot reach 4.5 on).
    const nearTo = (i: number) => {
      const a = parseInt(token('shell-mid').slice(1 + i * 2, 3 + i * 2), 16);
      const b = parseInt(token('shell-to').slice(1 + i * 2, 3 + i * 2), 16);
      return Math.round(a + (b - a) * 0.85)
        .toString(16)
        .padStart(2, '0');
    };
    const stops = [
      token('shell-from'),
      token('shell-mid'),
      `#${nearTo(0)}${nearTo(1)}${nearTo(2)}`,
      limed(token('shell-from')),
    ];
    for (const stop of stops) {
      expect(contrast(token('sidebar-muted'), stop)).toBeGreaterThanOrEqual(4.5);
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

describe('Resumen hero (#1111)', () => {
  // The hero's text is white (the arrow carries the direction; lime #D9F99D fails on the glow).
  // The lime glow sits top-right, away from the text: where text is it is at most ~15%.
  const glowed = (base: string, alpha: number) => {
    const mix = (i: number) => {
      const f = parseInt(base.slice(1 + i * 2, 3 + i * 2), 16);
      const l = parseInt(token('lime').slice(1 + i * 2, 3 + i * 2), 16);
      return Math.round(f * (1 - alpha) + l * alpha)
        .toString(16)
        .padStart(2, '0');
    };
    return `#${mix(0)}${mix(1)}${mix(2)}`;
  };
  it('white text passes on both hero stops and under a 15% lime glow', () => {
    for (const stop of [token('primary-hover'), token('primary')]) {
      expect(contrast('#ffffff', stop)).toBeGreaterThanOrEqual(4.5);
      expect(contrast('#ffffff', glowed(stop, 0.15))).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('the loss card (loss text on loss-soft) and the watch pill pass', () => {
    expect(contrast(token('loss'), token('loss-soft'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('warning-foreground'), token('warning-soft'))).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});
