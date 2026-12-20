import { afterEach, describe, expect, it, vi } from 'vitest';
import { engineIsTooOld } from './engineCheck';

/** A `CSS.supports` that knows only the listed conditions. */
function cssKnowing(...known: string[]) {
  return { supports: (condition: string) => known.includes(condition) };
}

const HAS = 'selector(:has(*))';
const CONTAINER = 'container-type: inline-size';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('engineIsTooOld (#1207)', () => {
  it('lets an engine with every feature start', () => {
    expect(engineIsTooOld(cssKnowing(HAS, CONTAINER))).toBe(false);
  });

  it('stops an engine without :has() (Chrome below 105)', () => {
    expect(engineIsTooOld(cssKnowing(CONTAINER))).toBe(true);
  });

  it('stops an engine without container queries', () => {
    expect(engineIsTooOld(cssKnowing(HAS))).toBe(true);
  });

  it('stops an engine with no CSS.supports at all', () => {
    expect(engineIsTooOld({})).toBe(true);
    vi.stubGlobal('CSS', undefined);
    expect(engineIsTooOld()).toBe(true);
  });

  it('reads the global CSS when none is passed', () => {
    vi.stubGlobal('CSS', cssKnowing(HAS, CONTAINER));
    expect(engineIsTooOld()).toBe(false);
    vi.stubGlobal('CSS', cssKnowing(CONTAINER));
    expect(engineIsTooOld()).toBe(true);
  });

  it('starts the app when the check itself throws: only a clear "no" stops it', () => {
    const broken = {
      supports: () => {
        throw new Error('boom');
      },
    };
    expect(engineIsTooOld(broken)).toBe(false);
  });
});
