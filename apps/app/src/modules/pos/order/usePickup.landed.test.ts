import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderTarget } from '../useOrderActions';
import { flushEffects, mount, render } from './hookHarness.testing';
import { usePickup } from './usePickup';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hookHarness.testing')).hooks,
}));

/** `setPickup` as the device runs it: it finishes (or fails) when the test says. */
const store = vi.hoisted(() => {
  const waiting: { resolve: () => void; reject: (e: unknown) => void }[] = [];
  return {
    commands: {
      setPickup() {
        return new Promise<void>((resolve, reject) => {
          waiting.push({ resolve, reject });
        });
      },
    },
    async land() {
      waiting.shift()?.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    async fail() {
      waiting.shift()?.reject(new Error('refused'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    reset() {
      waiting.length = 0;
    },
  };
});

vi.mock('../../../local/orderStore', () => ({ useOrderCommands: () => store.commands }));
vi.mock('../useOrderActions', () => ({ messageOf: (failure: unknown) => String(failure) }));

const target: OrderTarget = { orderId: 'A', tableId: null, guests: null };
const takeout = (pickupAt: string | null) =>
  ({
    id: 'A',
    status: 'open',
    table_id: null,
    channel: 'takeout',
    pickup_at: pickupAt,
    lines: [],
    changed_at: {},
  }) as unknown as Order;
const LATER = '2026-12-26T19:40:00.000Z';
const screen = (o: Order) => render(() => usePickup(target, o));

beforeEach(() => {
  mount();
  store.reset();
});

describe('usePickup: the chip keeps a saved choice until the order shows it (#1649)', () => {
  it('a save that lands before the order is read back never shows the old time', async () => {
    screen(takeout(null)).choose(LATER);
    expect(screen(takeout(null)).pickupAt).toBe(LATER);
    // The write landed; the order on screen is still the one read before it.
    await store.land();
    expect(screen(takeout(null)).pickupAt).toBe(LATER);
    // The order is read back with the time: the choice is the order's own from now on.
    expect(screen(takeout(LATER)).pickupAt).toBe(LATER);
    expect(screen(takeout(LATER)).pickupAt).toBe(LATER);
  });

  it('once the order has moved, a later change from elsewhere shows', async () => {
    screen(takeout(null)).choose(LATER);
    await store.land();
    screen(takeout(LATER));
    const other = '2026-12-26T20:00:00.000Z';
    expect(screen(takeout(other)).pickupAt).toBe(other);
  });

  it('a refused save goes back to the order time at once and says why', async () => {
    screen(takeout(null)).choose(LATER);
    await store.fail();
    const after = screen(takeout(null));
    expect(after.pickupAt).toBeNull();
    expect(after.error).toBe('Error: refused');
  });

  it('the same moment written another way counts as read back', async () => {
    const same = '2026-12-26T19:40:00Z';
    screen(takeout(null)).choose(LATER);
    // The order was read back with the moment, without milliseconds, before the write answered.
    screen(takeout(same));
    flushEffects();
    await store.land();
    expect(screen(takeout(same)).pickupAt).toBe(same);
  });
});
