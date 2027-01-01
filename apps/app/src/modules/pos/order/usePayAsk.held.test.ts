import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

/**
 * #2170 (proposed, recommended default, waiter loop r134): Cobrar on a table with dishes "En
 * espera" asks first. "Enviar y cobrar" sends them, then opens the pay sheet; "Quitar y cobrar"
 * takes them off the bill as unsent dishes, then opens the pay sheet. Nothing held is charged
 * unasked, and a closed bill never sends it.
 */

const open = { status: 'open' } as unknown as Order;
let shown: ({ id: string; seq: number } | undefined)[] = [];
let paid: boolean[] = [];
let sent = 0;
let soldOutDrops = 0;
let heldDrops = 0;
let dropAnswer: (ok: boolean) => void = () => undefined;
const payAfterSend = { current: false };

interface Screen {
  unsentCount: number;
  held: number;
  soldOut: number;
  sending: boolean;
}
const base: Screen = { unsentCount: 2, held: 2, soldOut: 0, sending: false };
const screen = (now: Partial<Screen> = {}) =>
  render(() =>
    usePayAsk({
      order: open,
      canSell: true,
      noTable: false,
      sendNote: null,
      ...base,
      ...now,
      dropSoldOut: () => {
        soldOutDrops += 1;
        return Promise.resolve(true);
      },
      dropHeld: () => {
        heldDrops += 1;
        return new Promise<boolean>((resolve) => {
          dropAnswer = resolve;
        });
      },
      sendAll: () => {
        sent += 1;
      },
      paying: false,
      setPaying: (value) => {
        paid.push(value);
      },
      showBill: (check) => {
        shown.push(check);
      },
      payAfterSend,
    }),
  );

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  flushEffects();
}

beforeEach(() => {
  mount();
  shown = [];
  paid = [];
  sent = 0;
  soldOutDrops = 0;
  heldDrops = 0;
  payAfterSend.current = false;
});

describe('usePayAsk: dishes "En espera" at Cobrar (#2170)', () => {
  it('Cobrar asks instead of opening the pay sheet', () => {
    screen().ask();
    expect(paid).toEqual([]);
    expect(screen().asking).toEqual({ kind: 'pay' });
  });

  it('"Quitar y cobrar" takes the held dishes off first and sends nothing', async () => {
    screen().ask();
    screen().goAnyway();
    expect(heldDrops).toBe(1);
    expect(sent).toBe(0);
    expect(paid).toEqual([]);
    dropAnswer(true);
    await settle();
    // Saved, but the order on screen still shows them: nothing opens yet.
    screen();
    flushEffects();
    expect(paid).toEqual([]);
    screen({ unsentCount: 0, held: 0 });
    flushEffects();
    expect(paid).toEqual([true]);
    expect(sent).toBe(0);
  });

  it('a removal that did not save keeps the cashier on the order', async () => {
    screen().ask();
    screen().goAnyway();
    dropAnswer(false);
    await settle();
    screen({ unsentCount: 0, held: 0 });
    flushEffects();
    expect(paid).toEqual([]);
  });

  it('"Enviar y cobrar" sends them all and never takes them off', () => {
    screen().ask();
    screen().sendAndGo();
    expect(heldDrops).toBe(0);
    expect(sent).toBe(1);
    screen({ sending: true });
    flushEffects();
    screen({ unsentCount: 0, held: 0 });
    flushEffects();
    expect(paid).toEqual([true]);
  });

  it('with a plain unsent dish too, "Quitar y cobrar" opens the pay sheet once the held ones are off', async () => {
    screen({ unsentCount: 3 }).ask();
    screen({ unsentCount: 3 }).goAnyway();
    expect(heldDrops).toBe(1);
    dropAnswer(true);
    await settle();
    // The plain dish is still unsent: it goes when the bill closes, as "Cobrar sin enviar".
    screen({ unsentCount: 1, held: 0 });
    flushEffects();
    expect(paid).toEqual([true]);
    expect(sent).toBe(0);
  });

  it('Cuenta asks the same way; "Quitar y ver cuenta" shows the bill once they are off', async () => {
    screen().askBill();
    expect(screen().asking).toEqual({ kind: 'bill' });
    screen().goAnyway();
    expect(shown).toEqual([]);
    dropAnswer(true);
    await settle();
    screen({ unsentCount: 0, held: 0 });
    flushEffects();
    expect(shown).toEqual([undefined]);
    expect(soldOutDrops).toBe(0);
  });
});
