import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderTarget } from '../useOrderActions';
import { moreGuests } from './GuestChips';
import { flushEffects, mount, render } from './hookHarness.testing';
import { useGuests } from './useGuests';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hookHarness.testing')).hooks,
}));

/**
 * The order commands, as the device runs them: one at a time in the order they were called
 * (`serially` in the order store), each finishing when the test lets it.
 */
const store = vi.hoisted(() => {
  const writes: { orderId: string; guests: number | null }[] = [];
  const waiting: (() => void)[] = [];
  let tick = 0;
  const commands = {
    setGuests(orderId: string, guests: number | null) {
      writes.push({ orderId, guests });
      tick += 1;
      const clock = `2026-12-20T10:00:00.${String(tick).padStart(3, '0')}Z`;
      return new Promise((resolve) => {
        waiting.push(() => {
          resolve({ id: orderId, guests, changed_at: { guests: clock } });
        });
      });
    },
  };
  return {
    commands,
    writes,
    /** Lets every write called so far finish, in order, and their callbacks run. */
    async finish() {
      while (waiting.length > 0) waiting.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    reset() {
      writes.length = 0;
      waiting.length = 0;
      tick = 0;
    },
  };
});

vi.mock('../../../local/orderStore', () => ({ useOrderCommands: () => store.commands }));
vi.mock('../useOrderActions', () => ({ messageOf: (failure: unknown) => String(failure) }));

const target: OrderTarget = { orderId: null, tableId: 'T1', guests: null };
// The order the first dish made: no guests yet (the waiter tapped while it was being saved).
const order = {
  id: 'A',
  status: 'open',
  table_id: 'T1',
  guests: null,
  lines: [],
  changed_at: {},
} as unknown as Order;

type Hook = ReturnType<typeof useGuests>;
const screen = (o: Order | null): Hook => render(() => useGuests(target, o));

beforeEach(() => {
  mount();
  store.reset();
});

describe('useGuests: a tap and the count held before the order (#1185)', () => {
  it('a "+" tapped before the held count is saved is the count that stays', async () => {
    // "2 personas" while the first dish is being saved: held, the order does not exist yet.
    screen(null).choose(2);
    expect(screen(null).guests).toBe(2);
    // The order is read back and shown; React runs the effect that saves the held 2 after
    // the paint, and the waiter's "+" lands first, on the order that is already on screen.
    const shown = screen(order);
    shown.choose(moreGuests(shown.guests));
    // The tap's render runs the waiting effect first (React flushes it before rendering).
    expect(screen(order).guests).toBe(7);
    await store.finish();
    expect(store.writes.at(-1)).toEqual({ orderId: 'A', guests: 7 });
    expect(screen(order).guests).toBe(7);
  });

  it('the held count saved first, then the "+" tap: the tap stays', async () => {
    screen(null).choose(2);
    screen(null);
    screen(order);
    flushEffects();
    const shown = screen(order);
    expect(shown.guests).toBe(2);
    shown.choose(moreGuests(shown.guests));
    expect(screen(order).guests).toBe(7);
    await store.finish();
    expect(store.writes).toEqual([
      { orderId: 'A', guests: 2 },
      { orderId: 'A', guests: 7 },
    ]);
    expect(screen(order).guests).toBe(7);
  });

  it('every order of tap, effect and save ends on the last tap', async () => {
    // The same two taps, with the order shown, its effect run and the saves finished at each
    // possible point between them.
    for (let appearsAfter = 0; appearsAfter <= 2; appearsAfter++) {
      for (const effectFirst of [true, false]) {
        for (const finishBetween of [true, false]) {
          mount();
          store.reset();
          let current: Order | null = null;
          const taps = [2, 'more'] as const;
          for (const [i, tap] of taps.entries()) {
            let shown: Hook | null = null;
            if (i === appearsAfter) {
              current = order;
              shown = screen(current);
              // Not run first: the tap uses the render the order appeared in.
              if (effectFirst) shown = null;
            }
            shown ??= screen(current);
            shown.choose(tap === 'more' ? moreGuests(shown.guests) : tap);
            if (finishBetween) await store.finish();
          }
          if (current === null) {
            current = order;
            screen(current);
          }
          screen(current);
          await store.finish();
          const why = `appears after ${String(appearsAfter)} taps, effect first ${String(effectFirst)}, finish between ${String(finishBetween)}`;
          expect(store.writes.at(-1)?.guests, why).toBe(7);
          expect(screen(current).guests, why).toBe(7);
        }
      }
    }
  });
});

describe('useGuests: an order another tablet made, taken by an empty screen (TM-2147)', () => {
  // The screen took Ana's order with no dish of its own (`useArrivingOrder`).
  const onTablet = (o: Order | null, adopted: string | null = 'ANA'): Hook =>
    render(() => useGuests(target, o, adopted));
  const theirs = (guests: number | null) =>
    ({ ...order, id: 'ANA', device_id: 'device-a', guests }) as unknown as Order;

  it('the count held on the empty screen leaves the other tablet’s count as it is', async () => {
    onTablet(null).choose(4);
    onTablet(theirs(2));
    flushEffects();
    await store.finish();
    expect(store.writes).toEqual([]);
    expect(onTablet(theirs(2)).guests).toBe(2);
  });

  it('a held clear does not wipe the other tablet’s count either', async () => {
    onTablet(null).choose(null);
    onTablet(theirs(3));
    flushEffects();
    await store.finish();
    expect(store.writes).toEqual([]);
  });

  it('fills the count when the other tablet’s order has none', async () => {
    onTablet(null).choose(4);
    onTablet(theirs(null));
    flushEffects();
    await store.finish();
    expect(store.writes).toEqual([{ orderId: 'ANA', guests: 4 }]);
  });

  it('this tablet’s own order still takes the newer held count', async () => {
    onTablet(null).choose(4);
    onTablet({ ...order, guests: 2 }, null);
    flushEffects();
    await store.finish();
    expect(store.writes).toEqual([{ orderId: 'A', guests: 4 }]);
  });

  it('a tap made while the first dish was saving wins, also when that dish landed on Ana’s order', async () => {
    // "2" held, a dish tapped (it carries the 2: `addDish` filled Ana's order, which had none),
    // then "3" while it saves: the newest tap is the count that stays (#1185).
    onTablet(null, null).choose(3);
    onTablet(theirs(2), null);
    flushEffects();
    await store.finish();
    expect(store.writes).toEqual([{ orderId: 'ANA', guests: 3 }]);
  });
});
