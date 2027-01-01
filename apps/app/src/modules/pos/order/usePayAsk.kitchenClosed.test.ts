import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendNote } from '../useOrderActions';
import { flushEffects, mount, render } from './hookHarness.testing';
import { usePayAsk } from './usePayAsk';

vi.mock('react', async (importOriginal) => {
  const { hooks } = await import('./hookHarness.testing');
  return {
    ...(await importOriginal<typeof import('react')>()),
    ...hooks,
    useLayoutEffect: hooks.useEffect,
  };
});

// #1837: Cobrar without sending, and a counter's Cobrar after a refused send, never let a kitchen
// dish through a closed kitchen: they go to the "La cocina cerró" sheet (the send path) first.

const open = { status: 'open' } as unknown as Order;
let paid: boolean[] = [];
let sent = 0;
let bills = 0;
const payAfterSend = { current: false };

const screen = (
  now: {
    noTable?: boolean;
    unsentCount?: number;
    kitchenHeld?: number;
    sending?: boolean;
    sendNote?: SendNote | null;
  } = {},
) =>
  render(() =>
    usePayAsk({
      order: open,
      canSell: true,
      noTable: false,
      unsentCount: 2,
      sending: false,
      sendNote: null,
      soldOut: 0,
      dropSoldOut: () => Promise.resolve(true),
      held: 0,
      dropHeld: () => Promise.resolve(true),
      sendAll: () => {
        sent += 1;
      },
      paying: false,
      setPaying: (value) => {
        paid.push(value);
      },
      showBill: () => {
        bills += 1;
      },
      payAfterSend,
      ...now,
    }),
  );

beforeEach(() => {
  mount();
  paid = [];
  sent = 0;
  bills = 0;
  payAfterSend.current = false;
});

describe('usePayAsk with the kitchen closed (#1837)', () => {
  it('"Cobrar sin enviar" asks the closed-kitchen sheet first instead of paying', () => {
    screen({ kitchenHeld: 1 }).ask();
    screen({ kitchenHeld: 1 }).goAnyway();
    expect(sent).toBe(1);
    expect(paid).toEqual([]);
  });

  it('a kitchen dish still unsent after the send never opens the pay sheet', () => {
    screen({ kitchenHeld: 1 }).ask();
    screen({ kitchenHeld: 1 }).goAnyway();
    screen({ kitchenHeld: 1, sending: true });
    // A bar dish went but the kitchen dish is still unsent: nobody pays for it unasked.
    screen({ kitchenHeld: 1, unsentCount: 1, sendNote: { tone: 'ok', text: 'Enviado.' } });
    flushEffects();
    screen({ kitchenHeld: 1, unsentCount: 1 });
    flushEffects();
    expect(paid).toEqual([]);
  });

  it('a counter Cobrar after a refused send sends again through the sheet', () => {
    vi.useFakeTimers();
    const counter = { noTable: true, kitchenHeld: 1 };
    screen(counter).ask();
    screen({ ...counter, sending: true });
    screen({ ...counter, sendNote: { tone: 'bad', text: 'No se guardó.' } });
    flushEffects();
    vi.advanceTimersByTime(3_100);
    expect(paid).toEqual([]);
    screen(counter).ask();
    expect(sent).toBe(2);
    expect(paid).toEqual([]);
    vi.useRealTimers();
  });

  // #1875 (proposed, chosen by supervisor): viewing the bill never needs a PIN; only sending the
  // kitchen dish or charging it does.
  it('"Ver cuenta sin enviar" shows the bill with no PIN and sends nothing', () => {
    screen({ kitchenHeld: 1 }).askBill();
    screen({ kitchenHeld: 1 }).goAnyway();
    expect(bills).toBe(1);
    expect(sent).toBe(0);
    expect(paid).toEqual([]);
  });

  it('with the kitchen open "Cobrar sin enviar" pays at once, as before', () => {
    screen().ask();
    screen().goAnyway();
    expect(sent).toBe(0);
    expect(paid).toEqual([true]);
  });
});
