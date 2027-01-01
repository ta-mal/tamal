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

/**
 * #1626: a dish nobody sent that ran out is never charged. Cobrar (and Cuenta) ask, take it off
 * the order first, and only then send the rest or open the pay sheet.
 */

const open = { status: 'open' } as unknown as Order;
let shown: ({ id: string; seq: number } | undefined)[] = [];
let paid: boolean[] = [];
let sent = 0;
let drops = 0;
let dropAnswer: (ok: boolean) => void = () => undefined;
const payAfterSend = { current: false };

interface Screen {
  noTable: boolean;
  unsentCount: number;
  soldOut: number;
  sending: boolean;
  sendNote: SendNote | null;
}
const base: Screen = { noTable: false, unsentCount: 0, soldOut: 1, sending: false, sendNote: null };
const screen = (now: Partial<Screen> = {}) =>
  render(() =>
    usePayAsk({
      order: open,
      canSell: true,
      ...base,
      ...now,
      // #2170: nothing "En espera" here (usePayAsk.held.test.ts)
      held: 0,
      dropHeld: () => Promise.resolve(true),
      dropSoldOut: () => {
        drops += 1;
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

/** Lets the drop's promise settle and the effects run. */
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
  drops = 0;
  payAfterSend.current = false;
});

describe('usePayAsk: a sold-out dish nobody sent (#1626)', () => {
  it('Cobrar with only a sold-out dish asks instead of opening the pay sheet', () => {
    screen().ask();
    expect(paid).toEqual([]);
    expect(screen().asking).toEqual({ kind: 'pay' });
  });

  it('"Quitar y cobrar" takes it off, and the pay sheet opens only once the order shows it gone', async () => {
    screen().ask();
    screen().goAnyway();
    expect(drops).toBe(1);
    expect(sent).toBe(0);
    expect(paid).toEqual([]);
    dropAnswer(true);
    await settle();
    // Saved, but the order on screen still has it: nothing opens yet.
    screen();
    flushEffects();
    expect(paid).toEqual([]);
    screen({ soldOut: 0 });
    flushEffects();
    expect(paid).toEqual([true]);
    expect(sent).toBe(0);
  });

  it('a removal that did not save keeps the cashier on the order', async () => {
    screen().ask();
    screen().goAnyway();
    dropAnswer(false);
    await settle();
    screen({ soldOut: 0 });
    flushEffects();
    expect(paid).toEqual([]);
    expect(screen().asking).toBeNull();
  });

  it('"Enviar y cobrar" takes the sold-out dish off before it sends the rest', async () => {
    screen({ unsentCount: 2 }).ask();
    expect(screen({ unsentCount: 2 }).asking).toEqual({ kind: 'pay' });
    screen({ unsentCount: 2 }).sendAndGo();
    expect(drops).toBe(1);
    expect(sent).toBe(0);
    dropAnswer(true);
    await settle();
    screen({ unsentCount: 2, soldOut: 0 });
    flushEffects();
    expect(sent).toBe(1);
    screen({ unsentCount: 2, soldOut: 0, sending: true });
    screen({ unsentCount: 0, soldOut: 0, sendNote: { tone: 'ok', text: 'Enviado a Cocina.' } });
    flushEffects();
    screen({ unsentCount: 0, soldOut: 0 });
    flushEffects();
    expect(paid).toEqual([true]);
  });

  it('a counter order asks too, rather than charging the sold-out dish', () => {
    screen({ noTable: true, unsentCount: 1 }).ask();
    expect(sent).toBe(0);
    expect(paid).toEqual([]);
    expect(screen({ noTable: true, unsentCount: 1 }).asking).toEqual({ kind: 'pay' });
  });

  it('Cuenta asks and "Quitar y ver cuenta" shows the bill once the dish is off', async () => {
    screen().askBill();
    expect(shown).toEqual([]);
    screen().goAnyway();
    dropAnswer(true);
    await settle();
    screen({ soldOut: 0 });
    flushEffects();
    expect(shown).toEqual([undefined]);
  });

  it('a dish that runs out while the rest is sent keeps the cashier on the order', () => {
    screen({ unsentCount: 1, soldOut: 0 }).ask();
    screen({ unsentCount: 1, soldOut: 0 }).sendAndGo();
    expect(sent).toBe(1);
    screen({ unsentCount: 1, soldOut: 0, sending: true });
    screen({ unsentCount: 0, soldOut: 1, sendNote: { tone: 'ok', text: 'Enviado a Cocina.' } });
    flushEffects();
    expect(paid).toEqual([]);
  });
});
