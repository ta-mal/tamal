import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, render } from './order/hookHarness.testing';
import { type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * TM-2195: "Volver a pedir" on two notices tapped one right after the other rings both dishes:
 * "Repetir"'s double-tap guard (one round per 700 ms) would drop the second while its notice
 * is already answered. "Repetir" itself keeps the guard.
 */
const store = vi.hoisted(() => {
  const state = {
    order: null as Order | null,
    calls: [] as { lineIds: readonly string[]; voided: boolean }[],
  };
  const commands = {
    repeatRound: (
      _orderId: string,
      lineIds: readonly string[],
      _checkId: string | null | undefined,
      options: { voided?: boolean } | undefined,
    ) => {
      state.calls.push({ lineIds, voided: options?.voided === true });
      return Promise.resolve({ order: state.order, added: [], pieces: 0, skipped: [] });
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
const order = { id: 'O1', status: 'open', table_id: 'T1', lines: [] } as unknown as Order;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mount();
  store.state.order = order;
  store.state.calls = [];
});

describe('"Volver a pedir" twice in a row (TM-2195)', () => {
  it('rings both dishes', async () => {
    const actions = render(() => useOrderActions(target, order, () => undefined));
    actions.repeat(['A'], () => undefined, null, { voided: true });
    actions.repeat(['B'], () => undefined, null, { voided: true });
    await settle();
    await settle();
    expect(store.state.calls).toEqual([
      { lineIds: ['A'], voided: true },
      { lineIds: ['B'], voided: true },
    ]);
  });

  it('"Repetir" tapped twice at once is still one round', async () => {
    const actions = render(() => useOrderActions(target, order, () => undefined));
    actions.repeat(['A'], () => undefined);
    actions.repeat(['A'], () => undefined);
    await settle();
    await settle();
    expect(store.state.calls).toEqual([{ lineIds: ['A'], voided: false }]);
  });
});
