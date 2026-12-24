import type { MenuItem, Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '../../strings';
import { mount, render } from './order/hookHarness.testing';
import { type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * #1259: the tablet joins this bill (A) into the table's older one (B) while a dish tapped on A
 * is still being saved. The dish fails on A, which is cancelled now; the screen shows B.
 */
const store = vi.hoisted(() => {
  const state = {
    fail: (() => undefined) as (why: Error) => void,
    added: [] as (string | null)[],
    sent: [] as string[],
  };
  const commands = {
    addDish: (target: { orderId: string | null }) => {
      state.added.push(target.orderId);
      return new Promise<never>((_, reject) => {
        state.fail = reject;
      });
    },
    sendOrder: (orderId: string) => {
      state.sent.push(orderId);
      return Promise.resolve({ sent: [{ stationName: 'Cocina' }], failed: [], unprinted: [] });
    },
  };
  return { commands, state };
});

vi.mock('../../local/orderStore', async () => ({
  PosError: (await import('../../local/orderDocs')).PosError,
  useOrderCommands: () => store.commands,
}));
vi.mock('../../local/useStations', () => ({ useStations: () => [] }));

const target: OrderTarget = { orderId: 'A', tableId: 'T1' };
const bill = (id: string) =>
  ({ id, status: 'open', table_id: 'T1', lines: [] }) as unknown as Order;
const taco = { id: 'taco', name: 'Taco' } as unknown as MenuItem;
const onSent = vi.fn();
const screen = (order: Order) =>
  render(() => useOrderActions(target, order, () => undefined, undefined, onSent));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mount();
  store.state.added = [];
  store.state.sent = [];
  onSent.mockReset();
});

describe('a join made while a dish and Enviar wait (#1259)', () => {
  it('sends nothing to the kitchen and says the bill was joined', async () => {
    screen(bill('A'));
    const tapped = screen(bill('A'));
    tapped.add(taco);
    tapped.send();
    await settle();
    expect(store.state.added).toEqual(['A']);
    // The join: the screen follows the dishes to B while the dish on A is still being saved.
    screen(bill('B'));
    store.state.fail(new Error('cancelled'));
    await settle();
    expect(store.state.sent).toEqual([]);
    expect(onSent).not.toHaveBeenCalled();
    const shown = screen(bill('B'));
    expect(shown.sendNote).toEqual({ tone: 'bad', text: S.pos.ticket.joinedBeforeSend });
    expect(shown.sending).toBe(false);
  });

  it('then the next dish and Enviar go to the bill that stays', async () => {
    screen(bill('A'));
    screen(bill('A')).add(taco);
    await settle();
    screen(bill('B'));
    store.state.fail(new Error('cancelled'));
    await settle();
    const after = screen(bill('B'));
    after.add(taco);
    await settle();
    expect(store.state.added).toEqual(['A', 'B']);
    store.state.fail(new Error('later'));
    await settle();
    screen(bill('B')).send();
    await settle();
    expect(store.state.sent).toEqual(['B']);
  });
});
