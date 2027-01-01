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

const CHECK = { id: 'check-2', seq: 2 };
const open = { status: 'open' } as unknown as Order;

let shown: ({ id: string; seq: number } | undefined)[] = [];
let paid: boolean[] = [];
let sent = 0;
const payAfterSend = { current: false };

interface Screen {
  noTable: boolean;
  unsentCount: number;
  sending: boolean;
  sendNote: SendNote | null;
}
const base: Screen = { noTable: false, unsentCount: 1, sending: false, sendNote: null };
const screen = (now: Partial<Screen> = {}) =>
  render(() =>
    usePayAsk({
      order: open,
      canSell: true,
      ...base,
      ...now,
      // #1626: no sold-out dish here (usePayAsk.soldOut.test.ts)
      soldOut: 0,
      dropSoldOut: () => Promise.resolve(true),
      // #2170: nothing "En espera" here (usePayAsk.held.test.ts)
      held: 0,
      dropHeld: () => Promise.resolve(true),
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

beforeEach(() => {
  mount();
  shown = [];
  paid = [];
  sent = 0;
  payAfterSend.current = false;
});

describe('usePayAsk: Cuenta with dishes unsent (#1214)', () => {
  it('asks first, and "Ver cuenta sin enviar" shows the bill of that check without sending', () => {
    screen().askBill(CHECK);
    expect(shown).toEqual([]);
    expect(screen().asking).toEqual({ kind: 'bill', check: CHECK });
    screen().goAnyway();
    expect(shown).toEqual([CHECK]);
    expect(sent).toBe(0);
    expect(screen().asking).toBeNull();
    expect(paid).toEqual([]);
  });

  it('with nothing unsent the bill opens at once, whole order or one check', () => {
    screen({ unsentCount: 0 }).askBill();
    screen({ unsentCount: 0 }).askBill(CHECK);
    expect(shown).toEqual([undefined, CHECK]);
    expect(screen({ unsentCount: 0 }).asking).toBeNull();
  });

  it('"Enviar y ver cuenta" sends once, then shows that check\'s bill once', () => {
    screen().askBill(CHECK);
    screen().sendAndGo();
    expect(sent).toBe(1);
    expect(payAfterSend.current).toBe(true);
    screen({ sending: true });
    screen({ sending: true });
    expect(shown).toEqual([]);
    // The send ended clean: nothing is unsent now.
    screen({ unsentCount: 0, sendNote: { tone: 'ok', text: 'Enviado.' } });
    flushEffects();
    screen({ unsentCount: 0 });
    flushEffects();
    expect(shown).toEqual([CHECK]);
    expect(paid).toEqual([]);
    expect(payAfterSend.current).toBe(false);
  });

  it('a kitchen ticket that did not come out still opens the bill, the dishes being sent (#1322)', () => {
    screen().askBill();
    screen().sendAndGo();
    screen({ sending: true });
    screen({ unsentCount: 0, sendNote: { tone: 'bad', text: 'No salió el ticket.' } });
    flushEffects();
    screen({ unsentCount: 0 });
    flushEffects();
    expect(shown).toEqual([undefined]);
    expect(payAfterSend.current).toBe(false);
  });

  it('Cobrar after a ticket that did not come out stays on the order to read it', () => {
    screen().ask();
    screen().sendAndGo();
    screen({ sending: true });
    screen({ unsentCount: 0, sendNote: { tone: 'bad', text: 'No salió el ticket.' } });
    flushEffects();
    screen({ unsentCount: 0 });
    flushEffects();
    expect(paid).toEqual([]);
    expect(shown).toEqual([]);
    expect(payAfterSend.current).toBe(false);
  });

  it('dishes still unsent after a failed send: no bill', () => {
    vi.useFakeTimers();
    screen().askBill();
    screen().sendAndGo();
    screen({ sending: true });
    screen({ unsentCount: 1, sendNote: { tone: 'bad', text: 'No se guardó.' } });
    flushEffects();
    vi.advanceTimersByTime(3_100);
    expect(shown).toEqual([]);
    expect(payAfterSend.current).toBe(false);
    vi.useRealTimers();
  });

  it('Cobrar still waits for its own send and opens the pay sheet, not the bill', () => {
    screen().ask();
    expect(screen().asking).toEqual({ kind: 'pay' });
    screen().sendAndGo();
    screen({ sending: true });
    screen({ unsentCount: 0, sendNote: { tone: 'ok', text: 'Enviado.' } });
    flushEffects();
    screen({ unsentCount: 0 });
    flushEffects();
    expect(paid).toEqual([true]);
    expect(shown).toEqual([]);
  });
});

describe('usePayAsk: an order with no table (#1594)', () => {
  it('Cobrar sends at once with no question and opens the pay sheet after a clean send', () => {
    screen({ noTable: true }).ask();
    expect(sent).toBe(1);
    expect(payAfterSend.current).toBe(true);
    expect(screen({ noTable: true }).asking).toBeNull();
    screen({ noTable: true, sending: true });
    screen({ noTable: true, unsentCount: 0, sendNote: { tone: 'ok', text: 'Enviado.' } });
    flushEffects();
    screen({ noTable: true, unsentCount: 0 });
    flushEffects();
    expect(paid).toEqual([true]);
  });

  it('a ticket that did not come out never blocks the pay sheet', () => {
    screen({ noTable: true }).ask();
    screen({ noTable: true, sending: true });
    screen({
      noTable: true,
      unsentCount: 0,
      sendNote: { tone: 'bad', text: 'No salió el ticket.' },
    });
    flushEffects();
    screen({ noTable: true, unsentCount: 0 });
    flushEffects();
    expect(paid).toEqual([true]);
  });

  it('a printer note while the order still shows the dish unsent: the pay sheet opens once it shows sent', () => {
    screen({ noTable: true }).ask();
    screen({ noTable: true, sending: true });
    const bad: SendNote = { tone: 'bad', text: 'No salió el ticket.' };
    screen({ noTable: true, unsentCount: 1, sendNote: bad });
    flushEffects();
    expect(paid).toEqual([]);
    screen({ noTable: true, unsentCount: 0, sendNote: bad });
    flushEffects();
    expect(paid).toEqual([true]);
  });

  it('a send that saved nothing keeps the cashier on the order once the wait is over', () => {
    vi.useFakeTimers();
    screen({ noTable: true }).ask();
    screen({ noTable: true, sending: true });
    screen({ noTable: true, unsentCount: 1, sendNote: { tone: 'bad', text: 'No se guardó.' } });
    flushEffects();
    vi.advanceTimersByTime(3_100);
    expect(paid).toEqual([]);
    expect(payAfterSend.current).toBe(false);
    vi.useRealTimers();
  });

  it('a send that ends with no note and the dish still unsent does not leave Cobrar armed; the next Cobrar goes on', () => {
    vi.useFakeTimers();
    screen({ noTable: true }).ask();
    screen({ noTable: true, sending: true });
    screen({ noTable: true, unsentCount: 1 });
    flushEffects();
    vi.advanceTimersByTime(3_100);
    expect(payAfterSend.current).toBe(false);
    expect(paid).toEqual([]);
    // Refused once: the next Cobrar opens the pay sheet instead of sending again.
    const before = sent;
    screen({ noTable: true }).ask();
    expect(sent).toBe(before);
    expect(paid).toEqual([true]);
    vi.useRealTimers();
  });

  it('a refused send says its note on the pay sheet only for the send that Cobrar started', () => {
    expect(screen({ noTable: true }).paySend).toBe(false);
    screen({ noTable: true }).ask();
    expect(screen({ noTable: true }).paySend).toBe(true);
    screen({ noTable: true, unsentCount: 0 }).ask();
    expect(screen({ noTable: true, unsentCount: 0 }).paySend).toBe(false);
  });

  it('with nothing unsent Cobrar opens the pay sheet and sends nothing', () => {
    screen({ noTable: true, unsentCount: 0 }).ask();
    expect(paid).toEqual([true]);
    expect(sent).toBe(0);
  });
});
