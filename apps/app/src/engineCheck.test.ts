import { afterEach, describe, expect, it, vi } from 'vitest';
import { engineIsTooOld, updatePlatform } from './engineCheck';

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

const IPAD_15 =
  'Mozilla/5.0 (iPad; CPU OS 15_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1';
const IPHONE_15 =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 15_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1';
const IPADOS_DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Safari/605.1.15';
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 11; SM-T500) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/100.0.0.0 Safari/537.36';

describe('updatePlatform (#1209): wording only, never the decision', () => {
  it('says apple for an iPad or an iPhone', () => {
    expect(updatePlatform({ userAgent: IPAD_15, maxTouchPoints: 5 })).toBe('apple');
    expect(updatePlatform({ userAgent: IPHONE_15, maxTouchPoints: 5 })).toBe('apple');
  });

  it('says apple for an iPad that sends the Mac user agent (touch points tell it apart)', () => {
    expect(updatePlatform({ userAgent: IPADOS_DESKTOP_UA, maxTouchPoints: 5 })).toBe('apple');
  });

  it('keeps android for a real Mac, an Android tablet and anything unknown', () => {
    expect(updatePlatform({ userAgent: IPADOS_DESKTOP_UA, maxTouchPoints: 0 })).toBe('android');
    expect(updatePlatform({ userAgent: ANDROID_CHROME, maxTouchPoints: 5 })).toBe('android');
    expect(updatePlatform({})).toBe('android');
  });

  it('reads the global navigator when none is passed', () => {
    vi.stubGlobal('navigator', { userAgent: IPAD_15, maxTouchPoints: 5 });
    expect(updatePlatform()).toBe('apple');
    vi.stubGlobal('navigator', undefined);
    expect(updatePlatform()).toBe('android');
  });
});
