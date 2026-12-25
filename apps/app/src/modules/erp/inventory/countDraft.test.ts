import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { hasDraft, keepDraft, readDraft } from './countDraft';

const HOUR = 60 * 60 * 1000;
const kept = new Map<string, string>();

beforeEach(() => {
  kept.clear();
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => kept.set(k, v),
      removeItem: (k: string) => kept.delete(k),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('a count comes back in its own branch, and is gone once it is left', () => {
  keepDraft('a', new Map([['tomato', '1.5']]));
  expect([...readDraft('a')]).toEqual([['tomato', '1.5']]);
  expect(hasDraft('b')).toBe(false);
  keepDraft('a', new Map());
  expect(kept.size).toBe(0);
});

test('it lasts 12 hours since the last thing typed', () => {
  keepDraft('a', new Map([['tomato', '1.5']]));
  vi.advanceTimersByTime(12 * HOUR);
  expect(hasDraft('a')).toBe(true);
  vi.advanceTimersByTime(1);
  expect(hasDraft('a')).toBe(false);
});

test.each(['nope', 'null', '[]', '{"at":1}', '{"at":9e15,"typed":[1,["a",2]]}'])(
  'what is not understood is no count: %s',
  (text) => {
    kept.set('tamal.count.a', text);
    expect(hasDraft('a')).toBe(false);
  },
);

test('storage that refuses never throws', () => {
  vi.stubGlobal('window', {});
  keepDraft('a', new Map([['tomato', '1.5']]));
  expect(hasDraft('a')).toBe(false);
});
