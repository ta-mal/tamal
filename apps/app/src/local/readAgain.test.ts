import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAgain } from './shiftStore';

/**
 * #720: a screen that reads the local database when a sync or a write changes it must not stay
 * on the old answer when that read fails (the database busy with the sync's own write): the
 * cash drawer never showed an open shift in a browser test under load.
 */
describe('readAgain', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hands over the answer of a read that works', async () => {
    const found = vi.fn();
    readAgain(() => Promise.resolve('desk'), found);
    await vi.advanceTimersByTimeAsync(0);
    expect(found.mock.calls).toEqual([['desk']]);
  });

  it('reads again after a failed read, and hands over the answer once', async () => {
    const found = vi.fn();
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('busy'))
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValue('desk');
    readAgain(read, found);
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(3);
    expect(found.mock.calls).toEqual([['desk']]);
  });

  it('gives up after five retries and stops when cancelled', async () => {
    const read = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('busy'));
    const found = vi.fn();
    readAgain(read, found);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(6);
    expect(found).not.toHaveBeenCalled();

    const again = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('busy'));
    const stop = readAgain(again, found);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('hands over nothing after it is cancelled', async () => {
    const found = vi.fn();
    const stop = readAgain(() => Promise.resolve('desk'), found);
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(found).not.toHaveBeenCalled();
  });
});
