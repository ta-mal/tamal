import { describe, expect, it, vi } from 'vitest';
import { forgetLocal, onForget } from './store';

/**
 * TM-1568 (round 3 of #1564): a screen's listener that throws when the tablet leaves its location
 * must not keep the printers and the database of that location on the device.
 */
const left = vi.hoisted(() => ({ printing: 0, sync: 0 }));

vi.mock('../print/service', () => ({
  forgetPrinting: () => {
    left.printing += 1;
  },
}));
vi.mock('../db/open', () => ({ openLocalDb: () => Promise.reject(new Error('no db here')) }));
vi.mock('./sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sync')>()),
  createSyncEngine: () => ({
    getState: () => ({}),
    subscribe: () => () => undefined,
    forget: () => {
      left.sync += 1;
      return Promise.resolve(0);
    },
  }),
}));

describe('forgetLocal', () => {
  it('a listener that throws does not stop the rest of the leaving', () => {
    const after = vi.fn();
    const stopBad = onForget(() => {
      throw new Error('a screen failed');
    });
    const stopAfter = onForget(after);
    expect(() => {
      forgetLocal();
    }).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(left).toEqual({ printing: 1, sync: 1 });
    stopBad();
    stopAfter();
  });
});
