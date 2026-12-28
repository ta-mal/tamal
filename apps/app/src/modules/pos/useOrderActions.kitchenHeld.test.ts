import type { Order, Station } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, render } from './order/hookHarness.testing';
import { type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * #1837: the kitchen closed between the tap and the send, so the store held kitchen dishes back:
 * the waiter stays on the table and is told, never taken off it with "Enviado a Barra" alone.
 */
const store = vi.hoisted(() => ({
  commands: {
    sendOrder: () =>
      Promise.resolve({
        sent: [{ stationName: 'Barra' }],
        failed: [],
        unprinted: [],
        heldBack: ['taco', 'sope'],
      }),
  },
}));

vi.mock('../../local/orderStore', async () => ({
  PosError: (await import('../../local/orderDocs')).PosError,
  useOrderCommands: () => store.commands,
}));
vi.mock('../../local/useStations', () => ({
  useStations: (): Station[] =>
    [
      { id: '00000000-0000-4000-8000-000000000700', name: 'Cocina', kind: 'kitchen' },
      { id: '00000000-0000-4000-8000-000000000701', name: 'Barra', kind: 'bar' },
    ] as Station[],
}));

const target: OrderTarget = { orderId: 'A', tableId: 'T1' };
const bill = {
  id: 'A',
  status: 'open',
  table_id: 'T1',
  lines: [
    { id: 'taco', name: 'Taco', qty: '1', menu_item_id: 'm1', sent_at: null },
    { id: 'sope', name: 'Sope', qty: '1', menu_item_id: 'm2', sent_at: null },
  ],
} as unknown as Order;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mount();
});

describe('Enviar when the store held kitchen dishes back (#1837)', () => {
  it('says the dishes wait for a manager and keeps the waiter on the table', async () => {
    const left: string[][] = [];
    const screen = () =>
      render(() =>
        useOrderActions(
          target,
          bill,
          () => undefined,
          undefined,
          (stations) => {
            left.push(stations);
          },
        ),
      );
    screen();
    screen().send();
    await settle();
    expect(screen().sendNote).toEqual({
      tone: 'warn',
      text: 'La cocina cerró: 2 platillos esperan el PIN de un gerente.',
    });
    expect(left).toEqual([]);
  });
});
