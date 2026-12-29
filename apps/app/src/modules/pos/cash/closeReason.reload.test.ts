import type { Centavos, DenominationCount } from '@tamal/api-client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * #1998 (security review): the count a reason step locked outlives a reload of the app. Kept only
 * in memory, a cashier who saw "Debía haber" could reload, count that sum and close with no
 * difference and no alert: the blind count would not be blind.
 */
const kept = new Map<string, string>();
const COUNTED: DenominationCount[] = [
  { denomination: 100000 as Centavos, count: 1 },
  { denomination: 5000 as Centavos, count: 1 },
];

/** The module as a freshly loaded app sees it: nothing in memory, only what the tablet kept. */
const reloaded = async () => {
  vi.resetModules();
  return import('./closeReason');
};

beforeEach(() => {
  kept.clear();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => kept.set(k, v),
      removeItem: (k: string) => kept.delete(k),
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test('a locked count comes back after the app reloads, and is gone once the shift closes', async () => {
  (await reloaded()).lockCount('shift-9', COUNTED);
  const after = await reloaded();
  expect(after.lockedCount('shift-9')).toEqual(COUNTED);
  expect(after.lockedCount('shift-8')).toBeNull();
  after.clearLockedCount('shift-9');
  expect((await reloaded()).lockedCount('shift-9')).toBeNull();
});

test('a stored lock that is not a count reads as none and is dropped, so the shift still closes', async () => {
  const bad = ['[1]', '[{"denomination":5000,"count":-1}]', '[{"denomination":"x","count":1}]'];
  for (const [i, value] of bad.entries()) {
    kept.set(`tamal.closeLock.bad-${String(i)}`, value);
    expect((await reloaded()).lockedCount(`bad-${String(i)}`), value).toBeNull();
    expect(kept.has(`tamal.closeLock.bad-${String(i)}`), value).toBe(false);
  }
});

test('a broken stored lock reads as none, and storage that refuses keeps it in memory', async () => {
  kept.set('tamal.closeLock.shift-7', '{not json');
  expect((await reloaded()).lockedCount('shift-7')).toBeNull();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: () => {
        throw new Error('refused');
      },
      setItem: () => {
        throw new Error('refused');
      },
      removeItem: () => {
        throw new Error('refused');
      },
    },
  });
  const mod = await reloaded();
  mod.lockCount('shift-6', COUNTED);
  expect(mod.lockedCount('shift-6')).toEqual(COUNTED);
});
