import type { Order, OrderLine } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '../../strings';
import { mount, render } from './order/hookHarness.testing';
import { type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * #1714 (proposed, recommended default "en-espera"): a tap on a dish's circle and the Enviar right
 * after it are worked out from the order as saved when their turn comes, never from the screen as
 * drawn at the tap: a dish let go just before "Enviar en espera" goes, the one still held stays;
 * two quick taps hold and let go; Enviar right after the last dish to go was held sends nothing.
 */
const store = vi.hoisted(() => {
  const state = {
    order: null as Order | null,
    holds: [] as (boolean | undefined)[],
    sends: [] as { only: readonly string[] | undefined; which: string | undefined }[],
    gate: Promise.resolve(),
  };
  const commands = {
    holdDishes: async (_orderId: string, lineIds: readonly string[], held: boolean | undefined) => {
      state.holds.push(held);
      // A slow save: the screen has not caught up when Enviar is tapped.
      await state.gate;
      const order = state.order;
      if (order === null) throw new Error('no order');
      state.order = {
        ...order,
        lines: (order.lines ?? []).map((line) =>
          lineIds.includes(line.id) ? { ...line, held: held === true } : line,
        ),
      };
      return state.order;
    },
    sendOrder: (
      _orderId: string,
      only: readonly string[] | undefined,
      _onPrinting: unknown,
      which: string | undefined,
    ) => {
      state.sends.push({ only, which });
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

const target: OrderTarget = { orderId: 'O1', tableId: 'T1' };
const line = (id: string, held: boolean, at: number): OrderLine =>
  ({
    id,
    held,
    menu_item_id: `m-${id}`,
    name: id,
    qty: '1',
    sent_at: null,
    void: null,
    superseded_by: null,
    created_at: new Date(Date.UTC(2026, 11, 27, 12, 0, at)).toISOString(),
  }) as unknown as OrderLine;
const bill = (lines: OrderLine[]) =>
  ({ id: 'O1', status: 'open', table_id: 'T1', lines }) as unknown as Order;
const onSent = vi.fn();
const screen = (order: Order) =>
  render(() => useOrderActions(target, order, () => undefined, undefined, onSent));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function slowSave(): () => void {
  let open: () => void = () => undefined;
  store.state.gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return open;
}

beforeEach(() => {
  mount();
  store.state.holds = [];
  store.state.sends = [];
  store.state.gate = Promise.resolve();
  onSent.mockReset();
});

describe('a hold and Enviar tapped one after the other (#1714)', () => {
  it('"Enviar en espera" right after a held dish was let go sends that dish, not the held one', async () => {
    const order = bill([line('X', true, 1), line('Y', true, 2)]);
    store.state.order = order;
    const open = slowSave();
    const actions = screen(order);
    actions.hold('X', true);
    // The screen still shows both held: its button is "Enviar en espera (2)".
    actions.send(undefined, 'waiting');
    open();
    await settle();
    await settle();
    expect(store.state.holds).toEqual([false]);
    expect(store.state.sends).toEqual([{ only: ['X'], which: 'ready' }]);
    // The held one is still to send: the waiter stays on the table and is told.
    expect(onSent).not.toHaveBeenCalled();
    expect(screen(store.state.order).sendNote).toEqual({
      tone: 'warn',
      text: `${S.pos.ticket.sentTo('Cocina')} ${S.pos.ticket.stillWaiting(1)}`,
    });
  });

  it('two quick taps on one circle hold the dish and let it go', async () => {
    const order = bill([line('X', false, 1), line('Y', false, 2)]);
    store.state.order = order;
    const open = slowSave();
    const actions = screen(order);
    // Both taps come from a screen that still shows the dish not held.
    actions.hold('X', false);
    actions.hold('X', false);
    open();
    await settle();
    await settle();
    expect(store.state.holds).toEqual([true, false]);
    expect(store.state.order.lines?.find((l) => l.id === 'X')?.held).toBe(false);
  });

  it('a tap that holds a dish another tablet held a moment before keeps it held', async () => {
    // Pulled: X held by another tablet; the circle tapped was drawn before, not held.
    const pulled = bill([line('X', true, 1), line('Y', false, 2)]);
    store.state.order = pulled;
    screen(pulled).hold('X', false);
    await settle();
    await settle();
    expect(store.state.holds).toEqual([true]);
    expect(store.state.order.lines?.find((l) => l.id === 'X')?.held).toBe(true);
  });

  it('Enviar right after the last dish to go was held sends nothing and says so', async () => {
    const order = bill([line('X', true, 1), line('Y', false, 2)]);
    store.state.order = order;
    const actions = screen(order);
    actions.hold('Y', false);
    actions.send(undefined, 'ready');
    await settle();
    await settle();
    expect(store.state.sends).toEqual([]);
    expect(screen(store.state.order).sendNote).toEqual({
      tone: 'warn',
      text: S.pos.ticket.allWaiting,
    });
  });

  it('"Enviar y cobrar" sends the held dishes too', async () => {
    const order = bill([line('X', true, 1), line('Y', false, 2)]);
    store.state.order = order;
    screen(order).send(undefined, 'all');
    await settle();
    expect(store.state.sends).toEqual([{ only: undefined, which: 'all' }]);
  });

  it('a held dish that ran out never goes, by "Enviar en espera" or by "Enviar y cobrar"', async () => {
    const order = bill([line('X', true, 1), line('Y', true, 2), line('Z', false, 3)]);
    store.state.order = order;
    const out = new Set(['X']);
    screen(order).send(out, 'all');
    await settle();
    expect(store.state.sends).toEqual([{ only: ['Y', 'Z'], which: 'all' }]);
    const held = bill([line('X', true, 1), line('Y', true, 2)]);
    store.state.order = held;
    store.state.sends = [];
    mount();
    screen(held).send(out, 'waiting');
    await settle();
    expect(store.state.sends).toEqual([{ only: ['Y'], which: 'waiting' }]);
  });

  it("the leave question's Enviar (#1718) sends her dish, not another waiter's draft or the held one", async () => {
    // X: "En espera"; Y: another waiter's draft on a table she does not hold; Z: hers.
    const order = bill([line('X', true, 1), line('Y', false, 2), line('Z', false, 3)]);
    store.state.order = order;
    screen(order).send(new Set(), 'ready', new Set(['Y']));
    await settle();
    expect(store.state.sends).toEqual([{ only: ['Z'], which: 'ready' }]);
  });

  it("with only another waiter's draft and held dishes left, nothing goes", async () => {
    // The screen's own call: her last dish to go was held before the tap reached the store.
    const order = bill([line('X', true, 1), line('Y', false, 2)]);
    store.state.order = order;
    const actions = screen(order);
    actions.send(new Set(), 'ready', new Set(['Y']));
    await settle();
    expect(store.state.sends).toEqual([]);
    expect(screen(order).sendNote).toEqual({ tone: 'warn', text: S.pos.ticket.allWaiting });
  });
});
