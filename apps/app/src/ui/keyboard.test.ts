import { describe, expect, it } from 'vitest';
import { keyboardInset } from './keyboard';

describe('how much of the page the on-screen keyboard covers', () => {
  it('is what the page is tall, less what is still visible', () => {
    // A phone 844 px tall with a keyboard of 336 px over its bottom.
    expect(keyboardInset(844, 508, 0)).toBe(336);
    // The browser moved the visible part up to show a field: less of the bottom is covered.
    expect(keyboardInset(844, 508, 100)).toBe(236);
  });

  it('is nothing with no keyboard, or when the page itself was made shorter', () => {
    expect(keyboardInset(844, 844, 0)).toBe(0);
    // Android inside the app: the web view is resized, so nothing is covered.
    expect(keyboardInset(508, 508, 0)).toBe(0);
  });

  it('does not take a browser bar that slides away for a keyboard', () => {
    expect(keyboardInset(844, 790, 0)).toBe(0);
    expect(keyboardInset(844, 843.6, 0)).toBe(0);
  });

  it('does not take two fingers zooming in for a keyboard', () => {
    expect(keyboardInset(844, 422, 0, 2)).toBe(0);
    expect(keyboardInset(844, 508, 0, 1)).toBe(336);
  });

  it('is a whole number of pixels', () => {
    expect(keyboardInset(844, 507.5, 0)).toBe(337);
  });
});
