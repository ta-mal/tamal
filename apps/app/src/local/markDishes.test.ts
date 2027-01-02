import type { PinSession } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuEntry } from './queries';

const written: string[] = [];
let failOn: string | null = null;

vi.mock('./store', () => ({ localDb: () => Promise.resolve({}) }));
vi.mock('./serverClock', () => ({ onServerClock: (ms: number) => ms }));
vi.mock('./availability', () => ({
  markAvailability: (_db: unknown, input: { itemId: string }) => {
    if (input.itemId === failOn) return Promise.reject(new Error('disk full'));
    written.push(input.itemId);
    return Promise.resolve();
  },
}));

const { markDishes, untilOf } = await import('./markDishes');

const dish = (id: string): MenuEntry => ({ id, name: id, price: 1, available: true });
const session = { staff_id: 's', started_at: '2027-01-01T00:00:00Z' } as PinSession;

describe('marking several dishes at once (#1877, TM-2289)', () => {
  beforeEach(() => {
    written.length = 0;
    failOn = null;
  });

  it('writes one fact per dish, in order', async () => {
    const out = await markDishes(
      { deviceId: 'd' },
      session,
      [dish('a'), dish('b')],
      false,
      'day_end',
    );
    expect(written).toEqual(['a', 'b']);
    expect(out.failed).toBe(false);
    expect(out.marked.map((d) => d.id)).toEqual(['a', 'b']);
  });

  it('stops at the first that fails and says what was written', async () => {
    failOn = 'b';
    const items = [dish('a'), dish('b'), dish('c')];
    const out = await markDishes({ deviceId: 'd' }, session, items, false, 'day_end');
    expect(written).toEqual(['a']);
    expect(out.failed).toBe(true);
    expect(out.marked.map((d) => d.id)).toEqual(['a']);
  });
});

describe('how long a mark lasts, for putting it back', () => {
  it('is "removed" with no end and "day_end" with one', () => {
    const soldOut = (ends_at: string | null) => ({ soldOut: { by: null, since: null, ends_at } });
    expect(untilOf(soldOut(null))).toBe('removed');
    expect(untilOf(soldOut('2027-01-02T11:00:00Z'))).toBe('day_end');
    expect(untilOf({})).toBe('day_end');
  });
});
